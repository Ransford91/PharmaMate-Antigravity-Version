import type { Medicine, SaleItem, SaleUnitType } from '../types';

export type SellUnitType = 'tablet' | 'strip' | 'pack';

export interface BreakBulkConfig {
  packPrice: number;
  tabletsInPack: number;
  stripsInPack: number;
  tabletsPerStrip: number;
  stripPrice: number;
  tabletPrice: number;
}

export interface BreakBulkValidationInput {
  packPrice: number;
  tabletsInPack: number;
  stripsInPack: number;
  stripPrice: number;
  tabletPrice: number;
  packCost: number | null;
}

export interface BreakBulkValidationResult {
  valid: boolean;
  error: string;
  tabletsPerStrip: number;
  tabletCost: number | null;
}

const STORAGE_KEY = 'pharmamate_break_bulk_configs_v1';

export function roundUpToNearestHalf(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.ceil(value * 2 - 1e-9) / 2;
}

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function formatShortGHS(value: number): string {
  if (!Number.isFinite(value)) return 'GH¢0';
  return Number.isInteger(value) ? `GH¢${value}` : `GH¢${value.toFixed(2)}`;
}

export function formatTabletsPerStrip(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, '');
}

function readAll(): Record<string, BreakBulkConfig> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, BreakBulkConfig>) : {};
  } catch {
    return {};
  }
}

function writeAll(map: Record<string, BreakBulkConfig>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors in restricted browsing contexts.
  }
}

/**
 * Reads any legacy browser-only break-bulk configuration without deleting it.
 * Used during Edit Medicine to migrate unsynced localStorage settings into Supabase.
 */
export function getLegacyLocalBreakBulkConfig(medicineId: string): BreakBulkConfig | null {
  const all = readAll();
  const cfg = all[medicineId];
  if (!cfg) return null;
  if (cfg.tabletsInPack <= 0 || cfg.stripsInPack <= 0) return null;
  return cfg;
}

/**
 * Authoritative DB-backed Break-Bulk configuration resolver.
 * Returns a valid BreakBulkConfig ONLY when persisted on the Medicine record
 * with whole-number strip conversion (units_per_pack % tablets_per_strip === 0)
 * and positive prices.
 */
export function getBreakBulkConfigForMedicine(
  medicine: Pick<
    Medicine,
    | 'id'
    | 'break_bulk'
    | 'units_per_pack'
    | 'tablets_per_strip'
    | 'pack_price'
    | 'strip_price'
    | 'tablet_price'
    | 'selling_price'
  >
): BreakBulkConfig | null {
  if (!medicine.break_bulk) return null;
  const tabletsInPack = Number(medicine.units_per_pack ?? 0);
  const tabletsPerStrip = Number(medicine.tablets_per_strip ?? 0);
  const packPrice = Number(medicine.pack_price ?? 0);
  const stripPrice = Number(medicine.strip_price ?? 0);
  const tabletPrice = Number(medicine.tablet_price ?? medicine.selling_price ?? 0);

  if (
    !Number.isInteger(tabletsInPack) ||
    tabletsInPack <= 0 ||
    !Number.isInteger(tabletsPerStrip) ||
    tabletsPerStrip <= 0 ||
    tabletsPerStrip > tabletsInPack ||
    tabletsInPack % tabletsPerStrip !== 0 ||
    !Number.isFinite(packPrice) ||
    packPrice <= 0 ||
    !Number.isFinite(stripPrice) ||
    stripPrice <= 0 ||
    !Number.isFinite(tabletPrice) ||
    tabletPrice <= 0
  ) {
    return null;
  }

  return {
    packPrice,
    tabletsInPack,
    stripsInPack: tabletsInPack / tabletsPerStrip,
    tabletsPerStrip,
    stripPrice,
    tabletPrice,
  };
}

/**
 * Compatibility helper: accepts either a Medicine record (preferred, DB-backed)
 * or a legacy medicineId string (reads legacy localStorage).
 */
export function getBreakBulkConfig(medicineOrId: string | Medicine): BreakBulkConfig | null {
  if (typeof medicineOrId === 'string') {
    return getLegacyLocalBreakBulkConfig(medicineOrId);
  }
  return getBreakBulkConfigForMedicine(medicineOrId);
}

export function saveBreakBulkConfig(medicineId: string, config: BreakBulkConfig): void {
  const all = readAll();
  all[medicineId] = config;
  writeAll(all);
}

export function removeBreakBulkConfig(medicineId: string): void {
  const all = readAll();
  if (!(medicineId in all)) return;
  delete all[medicineId];
  writeAll(all);
}

export function validateBreakBulkInputs(
  input: BreakBulkValidationInput
): BreakBulkValidationResult {
  if (!Number.isFinite(input.packPrice) || input.packPrice <= 0) {
    return {
      valid: false,
      error: 'Please enter a valid Pack Price greater than zero.',
      tabletsPerStrip: 0,
      tabletCost: null,
    };
  }
  if (roundMoney(input.packPrice) !== input.packPrice) {
    return {
      valid: false,
      error: 'Pack Price cannot have more than 2 decimal places.',
      tabletsPerStrip: 0,
      tabletCost: null,
    };
  }
  if (!Number.isInteger(input.tabletsInPack) || input.tabletsInPack <= 0) {
    return {
      valid: false,
      error: 'Please enter a whole number for Tablets in 1 Pack.',
      tabletsPerStrip: 0,
      tabletCost: null,
    };
  }
  if (!Number.isInteger(input.stripsInPack) || input.stripsInPack <= 0) {
    return {
      valid: false,
      error: 'Please enter a whole number for Strips in 1 Pack.',
      tabletsPerStrip: 0,
      tabletCost: null,
    };
  }
  if (input.stripsInPack > input.tabletsInPack) {
    return {
      valid: false,
      error: 'Strips in 1 Pack cannot be more than Tablets in 1 Pack.',
      tabletsPerStrip: 0,
      tabletCost: null,
    };
  }
  if (input.tabletsInPack % input.stripsInPack !== 0) {
    return {
      valid: false,
      error: `Tablets in 1 Pack (${input.tabletsInPack}) must divide evenly by Strips in 1 Pack (${input.stripsInPack}) so each strip contains a whole number of tablets.`,
      tabletsPerStrip: 0,
      tabletCost: null,
    };
  }
  const tabletsPerStrip = input.tabletsInPack / input.stripsInPack;
  if (!Number.isFinite(input.stripPrice) || input.stripPrice <= 0) {
    return {
      valid: false,
      error: 'Strip Price must be greater than zero.',
      tabletsPerStrip,
      tabletCost: null,
    };
  }
  if (roundMoney(input.stripPrice) !== input.stripPrice) {
    return {
      valid: false,
      error: 'Strip Price cannot have more than 2 decimal places.',
      tabletsPerStrip,
      tabletCost: null,
    };
  }
  if (!Number.isFinite(input.tabletPrice) || input.tabletPrice <= 0) {
    return {
      valid: false,
      error: 'Tablet Price must be greater than zero.',
      tabletsPerStrip,
      tabletCost: null,
    };
  }
  if (roundMoney(input.tabletPrice) !== input.tabletPrice) {
    return {
      valid: false,
      error: 'Tablet Price cannot have more than 2 decimal places.',
      tabletsPerStrip,
      tabletCost: null,
    };
  }

  let tabletCost: number | null = null;
  if (input.packCost !== null) {
    if (!Number.isFinite(input.packCost) || input.packCost < 0) {
      return {
        valid: false,
        error: 'Pack Cost Price cannot be negative.',
        tabletsPerStrip,
        tabletCost: null,
      };
    }
    if (roundMoney(input.packCost) !== input.packCost) {
      return {
        valid: false,
        error: 'Pack Cost Price cannot have more than 2 decimal places.',
        tabletsPerStrip,
        tabletCost: null,
      };
    }
    tabletCost = roundMoney(input.packCost / input.tabletsInPack);
  }

  return {
    valid: true,
    error: '',
    tabletsPerStrip,
    tabletCost,
  };
}

export interface BreakBulkSellOption {
  unit: SellUnitType;
  label: string;
  singularWord: string;
  pluralWord: string;
  price: number;
  tabletsPerUnit: number;
}

export function getBreakBulkOptions(config: BreakBulkConfig): BreakBulkSellOption[] {
  const stripCountLabel = formatTabletsPerStrip(config.tabletsPerStrip);
  return [
    {
      unit: 'tablet',
      label: '1 Tablet',
      singularWord: 'tablet',
      pluralWord: 'tablets',
      price: config.tabletPrice,
      tabletsPerUnit: 1,
    },
    {
      unit: 'strip',
      label: `1 Strip (${stripCountLabel})`,
      singularWord: 'strip',
      pluralWord: 'strips',
      price: config.stripPrice,
      tabletsPerUnit: config.tabletsPerStrip,
    },
    {
      unit: 'pack',
      label: `1 Pack (${config.tabletsInPack})`,
      singularWord: 'pack',
      pluralWord: 'packs',
      price: config.packPrice,
      tabletsPerUnit: config.tabletsInPack,
    },
  ];
}

export function formatSaleUnitWord(unitType: SaleUnitType | undefined, quantity: number): string {
  const singular = quantity === 1;
  switch (unitType) {
    case 'tablet':
      return singular ? 'tablet' : 'tablets';
    case 'strip':
      return singular ? 'strip' : 'strips';
    case 'pack':
      return singular ? 'pack' : 'packs';
    default:
      return singular ? 'unit' : 'units';
  }
}

/**
 * Formats a sale item's quantity & unit cleanly for receipts, WhatsApp, and sales history.
 * Preserves ordinary historical 'item' rows cleanly (e.g. "2 × GH₵ 5.00" without extra noise)
 * while showing clear unit & tablet conversion for tablet/strip/pack sales.
 */
export function formatSaleItemQuantitySummary(
  item: Pick<SaleItem, 'quantity' | 'unit_type' | 'units_deducted'>
): string {
  const unitType: SaleUnitType = item.unit_type ?? 'item';
  if (unitType === 'item') {
    return `${item.quantity} ${item.quantity === 1 ? 'unit' : 'units'}`;
  }
  const word = formatSaleUnitWord(unitType, item.quantity);
  if (
    (unitType === 'strip' || unitType === 'pack') &&
    typeof item.units_deducted === 'number' &&
    item.units_deducted > 0
  ) {
    return `${item.quantity} ${word} (${item.units_deducted} ${item.units_deducted === 1 ? 'tablet' : 'tablets'})`;
  }
  return `${item.quantity} ${word}`;
}
