export const additionalWarrantyLimits = { days: 1825, months: 60 } as const;
export type AdditionalWarrantyUnit = keyof typeof additionalWarrantyLimits;

export function isValidAdditionalWarranty(amount: unknown, unit: unknown) {
  return (amount === null && unit === null) ||
    ((unit === "days" || unit === "months") && typeof amount === "number" &&
      Number.isSafeInteger(amount) && amount >= 0 && amount <= additionalWarrantyLimits[unit]);
}

export function readAdditionalWarranty(form: FormData, options?: { keepUnchanged: boolean }) {
  if (!form.has("additional_warranty_amount")) return {};
  const amount = form.get("additional_warranty_amount");
  const unit = form.get("additional_warranty_unit");
  if (typeof amount !== "string") throw new Error("Informe um prazo adicional válido.");
  const originalAmount = form.get("original_additional_warranty_amount");
  const originalUnit = form.get("original_additional_warranty_unit");
  if (!amount.trim()) {
    if (options?.keepUnchanged && originalAmount === "") return {};
    return { additional_warranty_amount: null, additional_warranty_unit: null };
  }
  if (unit !== "days" && unit !== "months") throw new Error("Escolha dias ou meses para a garantia adicional.");
  const value = Number(amount);
  if (!/^\d+$/.test(amount.trim()) || !Number.isSafeInteger(value) || value > additionalWarrantyLimits[unit]) {
    throw new Error("Informe de 0 a 60 meses ou de 0 a 1.825 dias inteiros.");
  }
  if (options?.keepUnchanged && originalAmount === String(value) && originalUnit === unit) return {};
  return { additional_warranty_amount: value, additional_warranty_unit: unit };
}

export function additionalWarrantyLabel(amount: number | null | undefined, unit: string | null | undefined) {
  if (amount == null || (unit !== "months" && unit !== "days")) return "Não definida";
  if (amount === 0) return "Sem garantia contratual adicional — garantia legal preservada.";
  if (unit === "days") return amount === 1 ? "1 dia" : `${amount} dias`;
  return amount === 1 ? "1 mês" : `${amount} meses`;
}
