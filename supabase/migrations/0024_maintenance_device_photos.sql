-- Requires Supabase Storage and account approval from 0012–0013.
begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('maintenance-photos', 'maintenance-photos', false, 3145728, array['image/jpeg']);

alter table public.maintenance_orders
  add constraint maintenance_orders_photo_scope unique (organization_id, id);

create table public.maintenance_photos (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  order_id uuid not null,
  operation_id uuid not null,
  recorded_by uuid not null references auth.users(id),
  position text not null check (position in ('front', 'rear')),
  stage text not null check (stage in ('intake', 'delivery')),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  byte_size integer not null check (byte_size between 1 and 3145728),
  reserved_at timestamptz not null default now(),
  recorded_at timestamptz,
  object_path text generated always as (organization_id::text || '/' || order_id::text || '/' || id::text || '.jpg') stored,
  constraint maintenance_photos_order_scope foreign key (organization_id, order_id)
    references public.maintenance_orders (organization_id, id) on delete restrict,
  unique (organization_id, operation_id),
  unique (organization_id, order_id, recorded_by, stage, position, content_sha256),
  unique (object_path)
);

create index maintenance_photos_visible_order on public.maintenance_photos
  (organization_id, order_id, recorded_at desc, id) where recorded_at is not null;
alter table public.maintenance_photos enable row level security;
revoke all on public.maintenance_photos from public, anon, authenticated;
grant select on public.maintenance_photos to authenticated;

create policy maintenance_photos_read on public.maintenance_photos for select to authenticated using (
  recorded_at is not null
  and (select public.get_account_access_status()) = 'approved'
  and public.is_org_member(organization_id)
  and exists (
    select 1 from public.maintenance_orders o
    where o.id = order_id and o.organization_id = maintenance_photos.organization_id and o.deleted_at is null
  )
);

-- Normal users can read a confirmed object through its OS. All writes go through the server's
-- validated image pipeline. Restrictive policies also fence this bucket from broader policies.
create policy maintenance_photo_access_boundary on storage.objects as restrictive for select to authenticated using (
  bucket_id <> 'maintenance-photos' or exists (
    select 1 from public.maintenance_photos p where p.object_path = storage.objects.name
  )
);
create policy maintenance_photo_no_anon_read on storage.objects as restrictive for select to anon
  using (bucket_id <> 'maintenance-photos');
create policy maintenance_photo_download on storage.objects for select to authenticated using (
  bucket_id = 'maintenance-photos' and exists (
    select 1 from public.maintenance_photos p where p.object_path = storage.objects.name
  )
);
create policy maintenance_photo_no_client_insert on storage.objects as restrictive for insert to public
  with check (bucket_id <> 'maintenance-photos');
create policy maintenance_photo_no_client_update on storage.objects as restrictive for update to public
  using (bucket_id <> 'maintenance-photos') with check (bucket_id <> 'maintenance-photos');
create policy maintenance_photo_no_client_delete on storage.objects as restrictive for delete to public
  using (bucket_id <> 'maintenance-photos');

-- The server alone may reserve/finalize. Actor and organization come from its authenticated session.
create function public.record_maintenance_photo(
  p_org uuid, p_order uuid, p_actor uuid, p_operation uuid, p_position text, p_stage text,
  p_sha256 text, p_bytes integer, p_complete boolean
) returns table (object_path text, complete boolean)
language plpgsql security definer set search_path = '' as $$
declare
  v_order public.maintenance_orders;
  v_photo public.maintenance_photos;
begin
  if p_actor is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_org and m.user_id = p_actor and m.role in ('owner', 'admin', 'employee')
  ) then
    raise exception 'Acesso à manutenção negado.' using errcode = '42501';
  end if;

  select * into v_order from public.maintenance_orders o
  where o.id = p_order and o.organization_id = p_org and o.deleted_at is null
  for update;
  if not found then
    raise exception 'Acesso à manutenção negado.' using errcode = '42501';
  end if;

  select * into v_photo from public.maintenance_photos p
  where p.organization_id = p_org and p.operation_id = p_operation;
  if not found then
    -- A reload can lose the browser's operation id. The order lock serializes retries with the same content.
    select * into v_photo from public.maintenance_photos p
    where p.organization_id = p_org and p.order_id = p_order and p.recorded_by = p_actor
      and p.position = p_position and p.stage = p_stage and p.content_sha256 = p_sha256;
  end if;
  if not found then
    if p_complete or v_order.status = 'cancelado'
       or p_stage is distinct from (case when v_order.status = 'entregue' then 'delivery' else 'intake' end) then
      raise exception 'A situação da OS mudou. Atualize a página.' using errcode = '40001';
    end if;
    insert into public.maintenance_photos
      (organization_id, order_id, operation_id, recorded_by, position, stage, content_sha256, byte_size)
    values (p_org, p_order, p_operation, p_actor, p_position, p_stage, p_sha256, p_bytes)
    on conflict (organization_id, operation_id) do nothing;
    select * into strict v_photo from public.maintenance_photos p
    where p.organization_id = p_org and p.operation_id = p_operation;
  end if;

  if (v_photo.order_id, v_photo.recorded_by, v_photo.position, v_photo.stage, v_photo.content_sha256, v_photo.byte_size)
    is distinct from (p_order, p_actor, p_position, p_stage, p_sha256, p_bytes) then
    raise exception 'Tentativa de foto já utilizada.' using errcode = '22023';
  end if;

  if p_complete and v_photo.recorded_at is null then
    if not exists (
      select 1 from storage.objects o
      where o.bucket_id = 'maintenance-photos' and o.name = v_photo.object_path
        and o.metadata ->> 'mimetype' = 'image/jpeg' and o.metadata ->> 'size' = p_bytes::text
    ) then
      raise exception 'Imagem ainda não confirmada no Storage.' using errcode = '55000';
    end if;
    update public.maintenance_photos p set recorded_at = clock_timestamp()
    where p.id = v_photo.id returning * into v_photo;
  end if;

  return query select v_photo.object_path, v_photo.recorded_at is not null;
end;
$$;
revoke all on function public.record_maintenance_photo(uuid,uuid,uuid,uuid,text,text,text,integer,boolean)
  from public, anon, authenticated;
grant execute on function public.record_maintenance_photo(uuid,uuid,uuid,uuid,text,text,text,integer,boolean)
  to service_role;

-- Only reservations from this actor and this OS can be reconciled after a page reload.
create function public.recover_maintenance_photos(p_org uuid, p_order uuid, p_actor uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_count integer;
begin
  if p_actor is null or not exists (
    select 1 from public.organization_members m
    where m.organization_id = p_org and m.user_id = p_actor and m.role in ('owner', 'admin', 'employee')
  ) then
    raise exception 'Acesso à manutenção negado.' using errcode = '42501';
  end if;

  perform 1 from public.maintenance_orders o
  where o.id = p_order and o.organization_id = p_org and o.deleted_at is null
  for update;
  if not found then
    raise exception 'Acesso à manutenção negado.' using errcode = '42501';
  end if;

  update public.maintenance_photos p set recorded_at = clock_timestamp()
  from storage.objects o
  where p.organization_id = p_org and p.order_id = p_order and p.recorded_by = p_actor
    and p.recorded_at is null and o.bucket_id = 'maintenance-photos' and o.name = p.object_path
    and o.metadata ->> 'mimetype' = 'image/jpeg' and o.metadata ->> 'size' = p.byte_size::text;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.recover_maintenance_photos(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.recover_maintenance_photos(uuid,uuid,uuid) to service_role;

commit;
