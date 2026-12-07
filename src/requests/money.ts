import { AppException } from '../common/app-exception';

const MAX = BigInt(Number.MAX_SAFE_INTEGER);

export interface PricedLine {
  description: string;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
}

/** Server-side totals in BigInt; any intermediate value above MAX_SAFE_INTEGER -> 400. */
export function computeTotals(
  items: { description: string; quantity: number; unitPriceMinor: number }[],
): { lines: PricedLine[]; totalMinor: number } {
  let total = 0n;
  const lines = items.map((it) => {
    if (!Number.isSafeInteger(it.quantity) || !Number.isSafeInteger(it.unitPriceMinor)) throw overflow();
    const line = BigInt(it.quantity) * BigInt(it.unitPriceMinor);
    if (line > MAX) throw overflow();
    total += line;
    if (total > MAX) throw overflow();
    return { ...it, lineTotalMinor: Number(line) };
  });
  return { lines, totalMinor: Number(total) };
}

const overflow = () =>
  new AppException(400, 'AMOUNT_OVERFLOW', 'Amount exceeds the maximum supported value');
