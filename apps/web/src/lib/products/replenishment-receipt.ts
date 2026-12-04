export const REPLENISHMENT_BATCH_LIMIT = 100;

export function getSuggestedReplenishment(stock: number, minimum: number, extra: number) {
  return extra > 0 ? minimum + extra : Math.max(1, minimum - stock);
}

export function getReceiptLimit(suggested: number, stock: number) {
  return Math.min(suggested, 2147483647, 2147483647 - stock);
}

export function getReceiptQuantity(amount: string, limit: number) {
  if (!/^\d+$/.test(amount)) return null;
  const quantity = Number(amount);
  return Number.isSafeInteger(quantity) && quantity <= limit ? quantity : null;
}
