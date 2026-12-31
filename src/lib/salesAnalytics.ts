import { formatSaleUnitWord } from './breakBulk';
import { getStartOfMonth, getStartOfWeek, isSameLocalDay } from './format';
import type { PaymentMethod, Sale, SaleItem, SaleUnitType } from '../types';

export type SalesDateRangeFilter = 'today' | 'week' | 'month';

export interface ConsolidatedSaleMedicine {
  key: string;
  medicineId: string | null;
  label: string;
  genericName: string;
  quantity: number;
  unitSummary: string;
  lineTotal: number;
  batchNumbers: string[];
}

export interface TransactionMedicineSummary {
  items: ConsolidatedSaleMedicine[];
  primary: ConsolidatedSaleMedicine | null;
  additionalCount: number;
  totalUnits: number;
  isMultiItem: boolean;
}

export interface DailyMedicineSummaryRow {
  key: string;
  medicineId: string | null;
  medicineName: string;
  genericName: string;
  transactionCount: number;
  quantitySold: number;
  salesRevenue: number;
  batchCount: number;
}

export interface DailyMedicineSummary {
  dateStr: string;
  rows: DailyMedicineSummaryRow[];
  completedTransactions: number;
  voidedTransactions: number;
  totalUnitsSold: number;
  totalRevenue: number;
  distinctMedicinesSold: number;
  grossSales: number;
  collectedNonCredit: number;
  creditSalesTotal: number;
  creditCollected: number;
  collectedTotal: number;
  creditUnpaid: number;
}

export interface LocalDateBounds {
  start: Date;
  end: Date;
  startIso: string;
  endIso: string;
}

export interface SalesHistoryFilterOptions {
  dateFilter: SalesDateRangeFilter;
  medicineQuery?: string;
  paymentFilter?: PaymentMethod | 'all';
  referenceNow?: Date;
}

export interface PaginatedResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function normalizeSearchText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function formatUnitsLabel(quantity: number): string {
  const safe = Number.isFinite(quantity) ? quantity : 0;
  return `${safe} ${safe === 1 ? 'unit' : 'units'}`;
}

/**
 * Formats a historical sale-item medicine display label gracefully,
 * handling missing/deleted medicine references and avoiding duplicate strength suffixes.
 */
export function formatSaleItemMedicineLabel(
  item: Pick<SaleItem, 'medicine_name' | 'strength'>
): string {
  const rawName = (item.medicine_name ?? '').trim();
  const rawStrength = (item.strength ?? '').trim();

  if (!rawName) {
    return rawStrength ? `Unknown Medicine ${rawStrength}` : 'Unknown Medicine';
  }

  if (!rawStrength) {
    return rawName;
  }

  const lowerName = rawName.toLowerCase();
  const lowerStrength = rawStrength.toLowerCase();
  if (lowerName.includes(lowerStrength)) {
    return rawName;
  }

  return `${rawName} ${rawStrength}`;
}

/**
 * Groups identical medicines across multiple batches (and across transactions).
 * Uses medicine_id when available so multi-batch FEFO lines for the same medicine
 * consolidate into one medicine row, and falls back to normalized historical name
 * when a medicine record was deleted (medicine_id IS NULL).
 */
export function getSaleItemMedicineGroupKey(
  item: Pick<SaleItem, 'medicine_id' | 'medicine_name' | 'strength'>
): string {
  if (item.medicine_id && item.medicine_id.trim()) {
    return `id:${item.medicine_id.trim()}`;
  }
  return `name:${normalizeSearchText(formatSaleItemMedicineLabel(item))}`;
}

/**
 * Builds a concise medicine summary for a single transaction row while preserving
 * full consolidated item details for expandable disclosure.
 */
export function buildTransactionMedicineSummary(
  sale: Pick<Sale, 'items'>
): TransactionMedicineSummary {
  interface MutableConsolidated {
    key: string;
    medicineId: string | null;
    label: string;
    genericName: string;
    quantity: number;
    lineTotal: number;
    batchNumbers: string[];
    unitCounts: Map<SaleUnitType, number>;
    totalBaseTablets: number;
    hasStripOrPack: boolean;
  }

  const grouped = new Map<string, MutableConsolidated>();
  const seenItemIds = new Set<string>();

  for (const item of sale.items ?? []) {
    if (item.id && seenItemIds.has(item.id)) continue;
    if (item.id) seenItemIds.add(item.id);

    const key = getSaleItemMedicineGroupKey(item);
    const label = formatSaleItemMedicineLabel(item);
    const qty = Number(item.quantity) || 0;
    const lineTotal = Number(item.line_total) || 0;
    const batch = (item.batch_number ?? '').trim();
    const unitType: SaleUnitType = item.unit_type ?? 'item';
    const baseDeducted =
      unitType === 'strip' || unitType === 'pack'
        ? Number(item.units_deducted ?? qty) || 0
        : qty;

    const existing = grouped.get(key);
    if (existing) {
      existing.quantity += qty;
      existing.lineTotal = roundMoney(existing.lineTotal + lineTotal);
      existing.unitCounts.set(unitType, (existing.unitCounts.get(unitType) ?? 0) + qty);
      existing.totalBaseTablets += baseDeducted;
      if (unitType === 'strip' || unitType === 'pack') {
        existing.hasStripOrPack = true;
      }
      if (batch && !existing.batchNumbers.includes(batch)) {
        existing.batchNumbers.push(batch);
      }
    } else {
      const unitCounts = new Map<SaleUnitType, number>([[unitType, qty]]);
      grouped.set(key, {
        key,
        medicineId: item.medicine_id ?? null,
        label,
        genericName: (item.generic_name ?? '').trim(),
        quantity: qty,
        lineTotal: roundMoney(lineTotal),
        batchNumbers: batch ? [batch] : [],
        unitCounts,
        totalBaseTablets: baseDeducted,
        hasStripOrPack: unitType === 'strip' || unitType === 'pack',
      });
    }
  }

  const items: ConsolidatedSaleMedicine[] = Array.from(grouped.values()).map((entry) => {
    const unitTypes = Array.from(entry.unitCounts.keys());
    let unitSummary: string;
    if (unitTypes.length === 1 && unitTypes[0] === 'item') {
      unitSummary = formatUnitsLabel(entry.quantity);
    } else {
      const order: SaleUnitType[] = ['pack', 'strip', 'tablet', 'item'];
      const parts: string[] = [];
      for (const u of order) {
        const count = entry.unitCounts.get(u);
        if (count && count > 0) {
          parts.push(`${count} ${formatSaleUnitWord(u, count)}`);
        }
      }
      const joined = parts.join(', ');
      unitSummary =
        entry.hasStripOrPack && entry.totalBaseTablets > 0
          ? `${joined} (${entry.totalBaseTablets} ${entry.totalBaseTablets === 1 ? 'tablet' : 'tablets'})`
          : joined || formatUnitsLabel(entry.quantity);
    }

    return {
      key: entry.key,
      medicineId: entry.medicineId,
      label: entry.label,
      genericName: entry.genericName,
      quantity: entry.quantity,
      unitSummary,
      lineTotal: entry.lineTotal,
      batchNumbers: entry.batchNumbers,
    };
  });
  const primary = items[0] ?? null;
  const additionalCount = Math.max(0, items.length - 1);
  const totalUnits = items.reduce((sum, item) => sum + item.quantity, 0);

  return {
    items,
    primary,
    additionalCount,
    totalUnits,
    isMultiItem: items.length > 1,
  };
}

/**
 * Case-insensitive search across ALL medicines in a sale (not just the first displayed item).
 */
export function matchesMedicineSearch(
  sale: Pick<Sale, 'items'>,
  rawQuery: string
): boolean {
  const query = normalizeSearchText(rawQuery);
  if (!query) return true;

  for (const item of sale.items ?? []) {
    const label = normalizeSearchText(formatSaleItemMedicineLabel(item));
    const name = normalizeSearchText(item.medicine_name ?? '');
    const generic = normalizeSearchText(item.generic_name ?? '');
    if (label.includes(query) || name.includes(query) || generic.includes(query)) {
      return true;
    }
  }

  return false;
}

/**
 * Filters and sorts sales history by local date range, payment method, and medicine search.
 */
export function filterSalesHistory(
  sales: Sale[],
  options: SalesHistoryFilterOptions
): Sale[] {
  const now = options.referenceNow ?? new Date();
  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);
  const weekStart = getStartOfWeek(now);
  const monthStart = getStartOfMonth(now);
  const paymentFilter = options.paymentFilter ?? 'all';
  const medicineQuery = options.medicineQuery ?? '';

  return sales
    .filter((sale) => {
      if (options.dateFilter === 'today') {
        if (!isSameLocalDay(sale.created_at, now)) return false;
      } else {
        const saleDate = new Date(sale.created_at);
        if (Number.isNaN(saleDate.getTime()) || saleDate > endOfToday) return false;
        if (options.dateFilter === 'week' && saleDate < weekStart) return false;
        if (options.dateFilter === 'month' && saleDate < monthStart) return false;
      }

      if (paymentFilter !== 'all' && sale.payment_method !== paymentFilter) {
        return false;
      }

      if (!matchesMedicineSearch(sale, medicineQuery)) {
        return false;
      }

      return true;
    })
    .sort(
      (a, b) =>
        new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
}

/**
 * Computes exact local business-day UTC ISO boundaries for a YYYY-MM-DD date string.
 */
export function getLocalDateBounds(dateStr: string): LocalDateBounds {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((dateStr ?? '').trim());
  const now = new Date();
  const year = match ? Number(match[1]) : now.getFullYear();
  const month = match ? Number(match[2]) : now.getMonth() + 1;
  const day = match ? Number(match[3]) : now.getDate();

  const start = new Date(year, month - 1, day, 0, 0, 0, 0);
  const end = new Date(year, month - 1, day, 23, 59, 59, 999);

  return {
    start,
    end,
    startIso: start.toISOString(),
    endIso: end.toISOString(),
  };
}

export function isIsoWithinLocalDate(isoStr: string, dateStr: string): boolean {
  if (!isoStr || !dateStr) return false;
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return false;
  const { start, end } = getLocalDateBounds(dateStr);
  const ts = d.getTime();
  return ts >= start.getTime() && ts <= end.getTime();
}

export function shiftLocalDateString(dateStr: string, deltaDays: number): string {
  const { start } = getLocalDateBounds(dateStr);
  start.setDate(start.getDate() + deltaDays);
  const y = start.getFullYear();
  const m = String(start.getMonth() + 1).padStart(2, '0');
  const d = String(start.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Aggregates completed sales for a single local business date by medicine.
 * - Excludes canceled/voided sales from quantity, revenue, and transaction counts.
 * - Includes completed Cash, MTN MoMo, Telecel Cash, Card, and Credit sales.
 * - Merges identical medicines across multiple batches without double-counting transactions.
 * - Guards against duplicate sale_item IDs.
 * - Sorts by quantitySold DESC, salesRevenue DESC, medicineName ASC.
 */
export function buildDailyMedicineSummary(
  sales: Sale[],
  dateStr: string
): DailyMedicineSummary {
  const daySales = sales.filter((sale) =>
    isIsoWithinLocalDate(sale.created_at, dateStr)
  );

  const seenSaleIds = new Set<string>();
  const uniqueDaySales: Sale[] = [];
  for (const sale of daySales) {
    if (sale.id && seenSaleIds.has(sale.id)) continue;
    if (sale.id) seenSaleIds.add(sale.id);
    uniqueDaySales.push(sale);
  }

  const completedSales = uniqueDaySales.filter((s) => s.status !== 'voided');
  const voidedTransactions = uniqueDaySales.length - completedSales.length;

  interface MutableBucket {
    key: string;
    medicineId: string | null;
    medicineName: string;
    genericName: string;
    saleIds: Set<string>;
    batchKeys: Set<string>;
    quantitySold: number;
    salesRevenue: number;
  }

  const buckets = new Map<string, MutableBucket>();
  const seenSaleItemIds = new Set<string>();

  let collectedNonCredit = 0;
  let creditSalesTotal = 0;
  let creditCollected = 0;

  for (const sale of completedSales) {
    const saleTotal = Number(sale.total_amount) || 0;
    if (sale.is_credit) {
      creditSalesTotal = roundMoney(creditSalesTotal + saleTotal);
      const paid = Math.min(saleTotal, Math.max(0, Number(sale.credit_paid) || 0));
      creditCollected = roundMoney(creditCollected + paid);
    } else {
      collectedNonCredit = roundMoney(collectedNonCredit + saleTotal);
    }

    for (const item of sale.items ?? []) {
      if (item.id && seenSaleItemIds.has(item.id)) continue;
      if (item.id) seenSaleItemIds.add(item.id);

      const key = getSaleItemMedicineGroupKey(item);
      const label = formatSaleItemMedicineLabel(item);
      const unitType: SaleUnitType = item.unit_type ?? 'item';
      const qty =
        unitType === 'strip' || unitType === 'pack'
          ? Number(item.units_deducted ?? item.quantity) || 0
          : Number(item.quantity) || 0;
      const lineTotal = Number(item.line_total) || 0;
      const batchKey = (item.batch_id ?? '').trim() || (item.batch_number ?? '').trim();

      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          key,
          medicineId: item.medicine_id ?? null,
          medicineName: label,
          genericName: (item.generic_name ?? '').trim(),
          saleIds: new Set<string>(),
          batchKeys: new Set<string>(),
          quantitySold: 0,
          salesRevenue: 0,
        };
        buckets.set(key, bucket);
      }

      bucket.saleIds.add(sale.id);
      if (batchKey) {
        bucket.batchKeys.add(batchKey);
      }
      bucket.quantitySold += qty;
      bucket.salesRevenue = roundMoney(bucket.salesRevenue + lineTotal);
    }
  }

  const rows: DailyMedicineSummaryRow[] = Array.from(buckets.values())
    .map((bucket) => ({
      key: bucket.key,
      medicineId: bucket.medicineId,
      medicineName: bucket.medicineName,
      genericName: bucket.genericName,
      transactionCount: bucket.saleIds.size,
      quantitySold: bucket.quantitySold,
      salesRevenue: roundMoney(bucket.salesRevenue),
      batchCount: bucket.batchKeys.size,
    }))
    .sort((a, b) => {
      if (b.quantitySold !== a.quantitySold) return b.quantitySold - a.quantitySold;
      if (b.salesRevenue !== a.salesRevenue) return b.salesRevenue - a.salesRevenue;
      return a.medicineName.localeCompare(b.medicineName);
    });

  const totalUnitsSold = rows.reduce((sum, r) => sum + r.quantitySold, 0);
  const totalRevenue = roundMoney(
    rows.reduce((sum, r) => sum + r.salesRevenue, 0)
  );
  const grossSales = roundMoney(collectedNonCredit + creditSalesTotal);
  const collectedTotal = roundMoney(collectedNonCredit + creditCollected);
  const creditUnpaid = roundMoney(Math.max(0, creditSalesTotal - creditCollected));

  return {
    dateStr,
    rows,
    completedTransactions: completedSales.length,
    voidedTransactions,
    totalUnitsSold,
    totalRevenue,
    distinctMedicinesSold: rows.length,
    grossSales,
    collectedNonCredit,
    creditSalesTotal,
    creditCollected,
    collectedTotal,
    creditUnpaid,
  };
}

export interface TopSellingMedicineEntry {
  key: string;
  name: string;
  quantity: number;
  revenue: number;
}

/**
 * MEDIUM-1: Aggregates Top-N selling medicines for the current week using
 * consistent base units (`units_deducted` for 'strip' / 'pack' rows and
 * `quantity` for 'tablet' / 'item' rows) so packs, strips, and tablets rank
 * and sum consistently with Daily Sales Summary.
 */
export function buildWeeklyTopSellingMedicines(
  sales: Sale[],
  referenceNow: Date = new Date(),
  limit = 5
): TopSellingMedicineEntry[] {
  const weekStart = getStartOfWeek(referenceNow);
  const medTotals = new Map<string, TopSellingMedicineEntry>();
  const seenItemIds = new Set<string>();

  for (const sale of sales) {
    if (sale.status === 'voided') continue;
    const saleDate = new Date(sale.created_at);
    if (Number.isNaN(saleDate.getTime()) || saleDate < weekStart) continue;

    for (const item of sale.items ?? []) {
      if (item.id && seenItemIds.has(item.id)) continue;
      if (item.id) seenItemIds.add(item.id);

      const key = getSaleItemMedicineGroupKey(item);
      const unitType: SaleUnitType = item.unit_type ?? 'item';
      const baseQty =
        unitType === 'strip' || unitType === 'pack'
          ? Number(item.units_deducted ?? item.quantity) || 0
          : Number(item.quantity) || 0;
      const lineTotal = Number(item.line_total) || 0;

      const prev = medTotals.get(key) ?? {
        key,
        name: formatSaleItemMedicineLabel(item),
        quantity: 0,
        revenue: 0,
      };
      prev.quantity += baseQty;
      prev.revenue = roundMoney(prev.revenue + lineTotal);
      medTotals.set(key, prev);
    }
  }

  return Array.from(medTotals.values())
    .sort((a, b) => b.quantity - a.quantity || b.revenue - a.revenue || a.name.localeCompare(b.name))
    .slice(0, Math.max(0, limit));
}

export function paginateItems<T>(
  items: T[],
  requestedPage: number,
  pageSize: number
): PaginatedResult<T> {
  const safeSize = Math.max(1, Math.floor(pageSize));
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const page = Math.min(Math.max(1, Math.floor(requestedPage)), totalPages);
  const startIndex = totalItems === 0 ? 0 : (page - 1) * safeSize;
  const endIndex = Math.min(totalItems, startIndex + safeSize);

  return {
    items: items.slice(startIndex, endIndex),
    page,
    pageSize: safeSize,
    totalItems,
    totalPages,
    startIndex,
    endIndex,
  };
}
