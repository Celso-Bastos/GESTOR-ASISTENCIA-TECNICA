begin;

alter table public.product_model_templates
  add column replenishment_extra integer not null default 0
  constraint product_model_templates_replenishment_extra_nonnegative
  check (replenishment_extra >= 0);

-- Metadado editável sob a política existente. O privilégio de saldo permanece restrito.
grant update (replenishment_extra) on public.product_model_templates to authenticated;

commit;
