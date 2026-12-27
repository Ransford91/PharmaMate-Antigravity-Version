export type SellUnitType = 'tablet' | 'strip' | 'pack';

export interface BreakBulkConfig {
  packPrice: number;
  tabletsInPack: number;
  stripsInPack: number;
  tabletsPerStrip: number;
  stripPrice: number;
  tabletPrice: number;
}

const STORAGE_KEY = 'pharmamate_break_bulk_configs_v1';

export function roundUpToNearestHalf(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.ceil(value * 2 - 1e-9) / 2;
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

export function getBreakBulkConfig(medicineId: string): BreakBulkConfig | null {
  const all = readAll();
  const cfg = all[medicineId];
  if (!cfg) return null;
  if (cfg.tabletsInPack <= 0 || cfg.stripsInPack <= 0) return null;
  return cfg;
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
