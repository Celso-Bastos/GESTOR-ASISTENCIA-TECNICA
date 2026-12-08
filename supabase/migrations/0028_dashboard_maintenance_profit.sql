begin;

-- Depends on 0027. Return one aggregate row so REST row caps cannot truncate the calculation.
create function public.get_dashboard_maintenance_profit(
  p_organization_id uuid, p_start timestamptz, p_end_exclusive timestamptz
) returns table (
  delivered_count bigint, priced_count bigint, complete_count bigint, gross_cents text
)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if auth.uid() is null or public.get_account_access_status() is distinct from 'approved'
    or not coalesce(public.is_org_member(p_organization_id), false) then
    raise exception 'Organização indisponível.' using errcode = '42501';
  end if;
  if p_start is null or p_end_exclusive is null or p_start >= p_end_exclusive then
    raise exception 'Período inválido.' using errcode = '22023';
  end if;

  return query
  select count(*), count(o.final_price),
    count(*) filter (where o.final_price is not null and o.maintenance_cost is not null),
    trunc(sum((o.final_price - o.maintenance_cost) * 100)
      filter (where o.final_price is not null and o.maintenance_cost is not null))::text
  from public.maintenance_orders o
  where o.organization_id = p_organization_id and o.deleted_at is null
    and o.status = 'entregue' and o.delivered_at >= p_start and o.delivered_at < p_end_exclusive;
end;
$$;

revoke all on function public.get_dashboard_maintenance_profit(uuid,timestamptz,timestamptz) from public, anon;
grant execute on function public.get_dashboard_maintenance_profit(uuid,timestamptz,timestamptz) to authenticated;
commit;
