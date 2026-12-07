"use client";

import { formatCostInput, readMaintenanceCost } from "@/lib/maintenance/maintenance-cost";

export function MaintenanceCostField({value,original,compact=false}:{value?:string;original?:string;compact?:boolean}) {
  return <label className="grid gap-2 text-sm font-medium text-body">
    {compact ? "Valor gasto (R$)" : "Valor gasto na manutenção (R$)"}
    {original !== undefined && <input type="hidden" name="original_maintenance_cost" value={original}/>}
    <input className="min-h-11 w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-base text-foreground focus-visible:ring-2 focus-visible:ring-focus"
      name="maintenance_cost" defaultValue={value ?? ""} inputMode="decimal" maxLength={20} placeholder="Ex.: 65,00"
      onInput={event=>event.currentTarget.setCustomValidity("")}
      onBlur={event=>{
        const input = event.currentTarget;
        const form = new FormData();
        form.set("maintenance_cost",input.value);
        try {
          const parsed = readMaintenanceCost(form);
          input.value = formatCostInput(parsed.maintenance_cost);
          input.setCustomValidity("");
        } catch (error) {
          input.setCustomValidity(error instanceof Error ? error.message : "Valor gasto inválido.");
        }
      }} />
  </label>;
}
