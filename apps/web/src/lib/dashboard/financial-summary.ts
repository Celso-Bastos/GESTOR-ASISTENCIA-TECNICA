export const activityNames = { maintenance: "Manutenções", accessories: "Vendas de acessórios", phones: "Vendas de celulares" } as const;
export type Activity = keyof typeof activityNames;
export type FinancialFilter = Activity | "all";

export type FinancialTotals = {
  operations: number;
  priced: number;
  costed: number;
  complete: number;
  revenue: bigint | null;
  cost: bigint | null;
  matchedRevenue: bigint | null;
  gross: bigint | null;
};

export type FinancialBucket = FinancialTotals & {
  period: "current" | "previous";
  activity: Activity;
  month: string;
};

export function financialFilter(value: unknown): FinancialFilter {
  return value === "maintenance" || value === "accessories" || value === "phones" ? value : "all";
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function cents(value: unknown, count: number) {
  if (value === null && count === 0) return null;
  if (count > 0 && typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value);
  throw new Error("Invalid financial amount");
}

export function parseFinancialBuckets(value: unknown): FinancialBucket[] | null {
  if (!Array.isArray(value)) return null;
  const buckets: FinancialBucket[] = [];
  const seen = new Set<string>();
  try {
    for (const row of value) {
      if (!row || typeof row !== "object") return null;
      const { period, activity, month, operations, priced, costed, complete } = row;
      if ((period !== "current" && period !== "previous") || financialFilter(activity) === "all"
        || typeof month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)
        || !isCount(operations) || !isCount(priced) || !isCount(costed) || !isCount(complete)
        || complete > Math.min(priced, costed) || Math.max(priced, costed) > operations) return null;
      const key = `${period}/${activity}/${month}`;
      if (seen.has(key)) return null;
      seen.add(key);
      buckets.push({ period, activity, month, operations, priced, costed, complete,
        revenue: cents(row.revenue, priced), cost: cents(row.cost, costed),
        matchedRevenue: cents(row.matchedRevenue, complete), gross: cents(row.gross, complete) });
    }
  } catch {
    return null;
  }
  return buckets;
}

export function sumFinancial(buckets: FinancialTotals[]): FinancialTotals {
  const result: FinancialTotals = { operations: 0, priced: 0, costed: 0, complete: 0,
    revenue: null, cost: null, matchedRevenue: null, gross: null };
  for (const bucket of buckets) {
    for (const field of ["operations", "priced", "costed", "complete"] as const) result[field] += bucket[field];
    for (const field of ["revenue", "cost", "matchedRevenue", "gross"] as const) {
      const value = bucket[field];
      if (value !== null) result[field] = (result[field] ?? BigInt(0)) + value;
    }
  }
  return result;
}

function roundDivide(value: bigint, divisor: bigint) {
  const sign = value < BigInt(0) ? -BigInt(1) : BigInt(1);
  return sign * ((sign * value + divisor / BigInt(2)) / divisor);
}

export function averageFinancial(totals: FinancialTotals) {
  return totals.revenue === null || !totals.priced ? null : roundDivide(totals.revenue, BigInt(totals.priced));
}

export function financialPercent(numerator: bigint | null, denominator: bigint | null) {
  if (numerator === null || denominator === null || denominator <= BigInt(0)) return "—";
  const tenths = roundDivide(numerator * BigInt(1000), denominator);
  const magnitude = tenths < BigInt(0) ? -tenths : tenths;
  return `${tenths < BigInt(0) ? "−" : ""}${(magnitude / BigInt(10)).toLocaleString("pt-BR")},${magnitude % BigInt(10)}%`;
}
