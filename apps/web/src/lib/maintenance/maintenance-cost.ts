const zero = BigInt(0);
const hundred = BigInt(100);

export function readMaintenanceCost(form: FormData, keepUnchanged = false) {
  if (!form.has("maintenance_cost")) return {};
  const raw = form.get("maintenance_cost");
  if (typeof raw !== "string") throw new Error("Valor gasto inválido.");
  const input = raw.trim();
  let canonical: string | null = null;
  if (input) {
    const normalized = input.includes(",") && /^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(input)
      ? input.replace(/\./g, "").replace(",", ".")
      : input.replace(",", ".");
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(normalized)) {
      throw new Error("Informe um valor gasto válido, de zero até R$ 9.999.999.999,99, com até duas casas decimais.");
    }
    const [integer, fraction = ""] = normalized.split(".");
    canonical = BigInt(integer).toString() + "." + fraction.padEnd(2, "0");
  }

  if (keepUnchanged && form.get("original_maintenance_cost") === (canonical ?? "")) return {};
  return { maintenance_cost: canonical };
}

export function moneyCents(value: number | string | null | undefined): bigint | null {
  if (value == null) return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  return match ? BigInt(match[1]) * hundred + BigInt((match[2] ?? "").padEnd(2, "0")) : null;
}

export function formatCostInput(value: number | string | null | undefined, separator = ",") {
  const cents = moneyCents(value);
  return cents === null ? "" : String(cents / hundred) + separator + String(cents % hundred).padStart(2, "0");
}

export function grossMaintenanceResult(finalPrice: number | string | null | undefined, cost: number | string | null | undefined) {
  const revenue = moneyCents(finalPrice), expense = moneyCents(cost);
  return revenue === null || expense === null ? null : revenue - expense;
}

export function formatMaintenanceCents(value: bigint) {
  const negative = value < zero;
  const cents = negative ? -value : value;
  return (negative ? "-R$ " : "R$ ") + new Intl.NumberFormat("pt-BR").format(cents / hundred)
    + "," + String(cents % hundred).padStart(2, "0");
}

export function summarizeMaintenanceCosts(rows: readonly { final_price: number | string | null; maintenance_cost?: number | string | null }[]) {
  let totalCost = zero;
  let gross = zero;
  let complete = 0;
  let reported = 0;
  for (const row of rows) {
    const cost = moneyCents(row.maintenance_cost);
    if (cost === null) continue;
    totalCost += cost;
    reported++;
    const value = grossMaintenanceResult(row.final_price, row.maintenance_cost);
    if (value === null) continue;
    gross += value;
    complete++;
  }
  return { totalCost, gross, complete, reported, pending: rows.length - reported };
}
