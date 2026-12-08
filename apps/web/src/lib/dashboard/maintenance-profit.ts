export type MaintenanceProfit = {
  delivered: number;
  priced: number;
  complete: number;
  gross: bigint | null;
};

export function parseMaintenanceProfit(value: unknown): MaintenanceProfit | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const delivered = row.delivered_count;
  const priced = row.priced_count;
  const complete = row.complete_count;
  if (typeof delivered !== "number" || typeof priced !== "number" || typeof complete !== "number"
      || ![delivered, priced, complete].every(Number.isSafeInteger)
      || complete < 0 || complete > priced || priced > delivered) return null;
  if (complete === 0) {
    return row.gross_cents === null ? { delivered, priced, complete, gross: null } : null;
  }
  if (typeof row.gross_cents !== "string" || !/^-?\d+$/.test(row.gross_cents)) return null;
  return { delivered, priced, complete, gross: BigInt(row.gross_cents) };
}
