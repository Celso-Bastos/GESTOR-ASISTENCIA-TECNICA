begin;

-- Depends on the stock ledger (0017), maintenance cost (0027) and the dashboard access model (0028).
create function public.get_dashboard_financial_summary(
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
    select p.period, 'accessories', s.sold_at, s.total_price, m.cost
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
      where s.inventory_tracked and s.model_template_id is not null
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
