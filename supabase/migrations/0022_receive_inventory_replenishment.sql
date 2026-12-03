begin;

create table public.inventory_replenishment_receipts (
  organization_id uuid not null references public.organizations(id),
  operation_id uuid not null,
  received_by uuid not null references auth.users(id),
  received_at timestamptz not null default now(),
  request jsonb not null,
  primary key (organization_id, operation_id)
);
alter table public.inventory_replenishment_receipts enable row level security;
revoke all on public.inventory_replenishment_receipts from public, anon, authenticated;

-- A chave por organização coordena somente as alterações relevantes ao filtro.
create function public.lock_replenishment_supplier_scope() returns trigger
language plpgsql set search_path = '' as $$
begin
  if TG_OP <> 'INSERT' and not pg_try_advisory_xact_lock(hashtextextended(OLD.organization_id::text, 22002)) then
    raise exception 'Recebimento em andamento nesta organização. Tente novamente.' using errcode = '55P03';
  end if;
  if TG_OP <> 'DELETE' and (TG_OP = 'INSERT' or NEW.organization_id is distinct from OLD.organization_id)
     and not pg_try_advisory_xact_lock(hashtextextended(NEW.organization_id::text, 22002)) then
    raise exception 'Recebimento em andamento nesta organização. Tente novamente.' using errcode = '55P03';
  end if;
  return null;
end;
$$;
revoke all on function public.lock_replenishment_supplier_scope() from public, anon, authenticated;

create trigger lock_replenishment_supplier_scope
after insert or update or delete on public.inventory_suppliers
for each row execute function public.lock_replenishment_supplier_scope();
create trigger lock_replenishment_supplier_scope
after insert or update or delete on public.inventory_product_suppliers
for each row execute function public.lock_replenishment_supplier_scope();

create function public.receive_inventory_replenishment(
  p_organization_id uuid, p_operation_id uuid, p_category text, p_supplier_id uuid,
  p_without_supplier boolean, p_search text, p_items jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_request jsonb;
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
  select count(distinct item.id), sum(item.quantity)
    into v_count, v_units
    from jsonb_to_recordset(p_items) as item(id uuid, quantity integer)
    where item.quantity > 0;
  if v_count <> jsonb_array_length(p_items) then
    raise exception 'Seleção ou quantidade inválida.' using errcode = '22023';
  end if;

  v_request := jsonb_build_array(p_category, p_supplier_id, p_without_supplier, p_search, p_items);
  -- A chave única também serializa reenvios simultâneos, antes de verificar saldos.
  insert into public.inventory_replenishment_receipts (organization_id, operation_id, received_by, request)
    values (p_organization_id, p_operation_id, v_user, v_request)
    on conflict do nothing;
  if not found then
    select * into v_receipt from public.inventory_replenishment_receipts
      where organization_id = p_organization_id and operation_id = p_operation_id;
    if v_receipt.received_by is distinct from v_user or v_receipt.request is distinct from v_request then
      raise exception 'Identificador de recebimento já utilizado.' using errcode = '22023';
    end if;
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
    perform public.register_inventory_movement(p_organization_id, v_item.id, 'entry', v_item.quantity,
      null, 'Reposição recebida', 'Lote: ' || p_operation_id::text);
  end loop;

  return jsonb_build_object('products', v_count, 'units', v_units);
end;
$$;
revoke all on function public.receive_inventory_replenishment(uuid,uuid,text,uuid,boolean,text,jsonb) from public, anon;
grant execute on function public.receive_inventory_replenishment(uuid,uuid,text,uuid,boolean,text,jsonb) to authenticated;

commit;
