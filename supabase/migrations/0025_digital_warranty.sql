begin;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('signed-warranty','signed-warranty',false,4194304,array['application/pdf']);

create table public.digital_warranty_settings (
 organization_id uuid primary key references public.organizations(id),
 revision uuid not null default gen_random_uuid(),
 details jsonb not null
);
create table public.digital_warranty_requests (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 order_id uuid not null,
 prepared_by uuid not null references auth.users(id),
 token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
 source jsonb not null,
 document jsonb not null,
 prepared_at timestamptz not null default now(),
 expires_at timestamptz not null default (now() + interval '7 days'),
 revoked_at timestamptz,
 signer text,
 strokes jsonb,
 signed_at timestamptz,
 copy_hash text unique check (copy_hash ~ '^[a-f0-9]{64}$'),
 pdf_hash text check (pdf_hash ~ '^[a-f0-9]{64}$'),
 pdf_at timestamptz,
 manual_sent_at timestamptz,
 foreign key (organization_id,order_id) references public.maintenance_orders(organization_id,id),
 check ((signed_at is null and signer is null and strokes is null and copy_hash is null)
     or (signed_at is not null and signer is not null and strokes is not null and copy_hash is not null and revoked_at is null)),
 check ((pdf_hash is null) = (pdf_at is null)),
 check (pdf_at is null or signed_at is not null)
);
create index digital_warranty_history on public.digital_warranty_requests(organization_id,order_id,prepared_at desc);
create unique index digital_warranty_active on public.digital_warranty_requests(order_id) where revoked_at is null and signed_at is null;
create table public.digital_warranty_rate (shard integer primary key check (shard between 0 and 256), minute timestamptz not null, hits integer not null);

alter table public.digital_warranty_settings enable row level security;
alter table public.digital_warranty_requests enable row level security;
alter table public.digital_warranty_rate enable row level security;
revoke all on public.digital_warranty_settings, public.digital_warranty_requests, public.digital_warranty_rate from public, anon, authenticated, service_role;
grant select,insert,update on public.digital_warranty_settings, public.digital_warranty_requests, public.digital_warranty_rate to service_role;

create policy signed_warranty_no_client_access on storage.objects as restrictive for all to public
 using (bucket_id <> 'signed-warranty') with check (bucket_id <> 'signed-warranty');


create function public.protect_digital_warranty() returns trigger language plpgsql set search_path = '' as $$
begin
 if (to_jsonb(old) - array['revoked_at','signer','strokes','signed_at','copy_hash','pdf_hash','pdf_at','manual_sent_at'])
      is distinct from (to_jsonb(new) - array['revoked_at','signer','strokes','signed_at','copy_hash','pdf_hash','pdf_at','manual_sent_at'])
   or (old.revoked_at is not null and old.revoked_at is distinct from new.revoked_at)
   or (old.signed_at is not null and (old.signed_at,old.signer,old.strokes,old.copy_hash)
                                     is distinct from (new.signed_at,new.signer,new.strokes,new.copy_hash))
   or (old.pdf_at is not null and (old.pdf_at,old.pdf_hash) is distinct from (new.pdf_at,new.pdf_hash))
   or (old.manual_sent_at is not null and old.manual_sent_at is distinct from new.manual_sent_at) then
   raise exception 'Evidência do termo imutável' using errcode='22023';
 end if;
 return new;
end;
$$;
revoke all on function public.protect_digital_warranty() from public, anon, authenticated;
create trigger digital_warranty_immutable before update on public.digital_warranty_requests
 for each row execute function public.protect_digital_warranty();


create function public.save_digital_warranty_settings(p_org uuid,p_actor uuid,p_details jsonb)
returns void language plpgsql set search_path = '' as $$
begin
 if not exists(select 1 from public.organization_members where organization_id=p_org and user_id=p_actor
                 and role in ('owner','admin')) then
  raise exception 'Acesso negado' using errcode='42501';
 end if;
 insert into public.digital_warranty_settings(organization_id,details) values(p_org,p_details)
 on conflict(organization_id) do update set details=excluded.details,revision=gen_random_uuid();
end;
$$;
revoke all on function public.save_digital_warranty_settings(uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.save_digital_warranty_settings(uuid,uuid,jsonb) to service_role;

create function public.digital_warranty_source(p_org uuid,p_order uuid) returns jsonb
language sql stable set search_path = '' as $$
 select jsonb_build_object('settings',s.details,'revision',s.revision,
   'number',o.order_number,'status',o.status,'delivered',o.delivered_at,'warranty',o.warranty_enabled,'orderUpdated',o.updated_at,
   'customer',c.name,'phone',c.phone_normalized,'brand',d.brand,'model',d.model,
   'completed',(select max(e.created_at) from public.maintenance_events e
       where e.organization_id=p_org and e.maintenance_order_id=o.id and e.new_status='pronto_para_entrega'))
 from public.maintenance_orders o
 join public.digital_warranty_settings s on s.organization_id=o.organization_id
 join public.customers c on c.id=o.customer_id and c.organization_id=o.organization_id and c.deleted_at is null
 join public.devices d on d.id=o.device_id and d.organization_id=o.organization_id
 where o.id=p_order and o.organization_id=p_org and o.deleted_at is null
$$;

create function public.prepare_digital_warranty(p_org uuid,p_order uuid,p_actor uuid,p_token text,p_source jsonb,p_document jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare v_id uuid;
begin
 if not exists(select 1 from public.organization_members where organization_id=p_org and user_id=p_actor) then
   raise exception 'Acesso negado' using errcode='42501';
 end if;
 perform 1 from public.maintenance_orders where id=p_order and organization_id=p_org for update;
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

create function public.sign_digital_warranty(p_hash text,p_copy text,p_signer text,p_strokes jsonb) returns uuid
language plpgsql set search_path = '' as $$
declare r public.digital_warranty_requests;
begin
 select * into r from public.digital_warranty_requests where token_hash=p_hash;
 if not found then return null; end if;
 perform 1 from public.maintenance_orders where id=r.order_id and organization_id=r.organization_id for update;

 perform 1 from public.digital_warranty_settings where organization_id=r.organization_id for share;
 perform 1 from public.customers c join public.maintenance_orders o on o.customer_id=c.id
  where o.id=r.order_id and o.organization_id=r.organization_id for share of c;
 perform 1 from public.devices d join public.maintenance_orders o on o.device_id=d.id
  where o.id=r.order_id and o.organization_id=r.organization_id for share of d;
 select * into r from public.digital_warranty_requests where id=r.id for update;
 if r.signed_at is not null then
   if r.copy_hash=p_copy and r.signer=p_signer and r.strokes=p_strokes then return r.id; end if;
   return null;
 end if;
 if r.revoked_at is not null or r.expires_at <= now()
   or public.digital_warranty_source(r.organization_id,r.order_id) is distinct from r.source then return null; end if;
 if p_signer is null or length(btrim(p_signer)) not between 2 and 120
   or jsonb_typeof(p_strokes) is distinct from 'array' or jsonb_array_length(p_strokes) not between 1 and 40
   or length(p_strokes::text)>50000 then return null; end if;
 update public.digital_warranty_requests set signer=p_signer,strokes=p_strokes,signed_at=clock_timestamp(),copy_hash=p_copy
 where id=r.id;
 return r.id;
end;
$$;

create function public.allow_digital_warranty_request(p_shard integer) returns boolean
language plpgsql set search_path = '' as $$
declare n integer;
begin
 insert into public.digital_warranty_rate as rate(shard,minute,hits) values(p_shard,date_trunc('minute',now()),1)
 on conflict(shard) do update set minute=excluded.minute,
 hits=case when rate.minute=excluded.minute then least(rate.hits+1,1001) else 1 end
 returning hits into n;
 return n<=case when p_shard=256 then 1000 else 40 end;
end;
$$;

revoke all on function public.digital_warranty_source(uuid,uuid), public.prepare_digital_warranty(uuid,uuid,uuid,text,jsonb,jsonb),
 public.sign_digital_warranty(text,text,text,jsonb), public.allow_digital_warranty_request(integer) from public, anon, authenticated;
grant execute on function public.digital_warranty_source(uuid,uuid), public.prepare_digital_warranty(uuid,uuid,uuid,text,jsonb,jsonb),
 public.sign_digital_warranty(text,text,text,jsonb), public.allow_digital_warranty_request(integer) to service_role;
commit;
