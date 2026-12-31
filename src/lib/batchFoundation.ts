import type { MedicineCategory } from '../types';

export type BatchFoundationStatus = 'unknown' | 'detected' | 'missing';

export interface MedicineMetadataInput {
  name: string;
  generic_name: string;
  brand: string;
  category: MedicineCategory;
  strength: string;
  selling_price: number;
  cost_price: number;
  stock_quantity: number;
  batch_number: string;
  expiry_date: string;
  supplier_id: string | null;
  supplier_name: string;
  requires_prescription: boolean;
}

export interface MedicineUpdateOptions {
  /**
   * When V2.03.01 multi-batch tracking is detected, batch_number and
   * expiry_date are aggregate representations managed per batch via Restock
   * and must not be overwritten by metadata edits.
   */
  lockBatchFields?: boolean;
  /**
   * When Break-Bulk pricing & cost are managed atomically via
   * configure_medicine_break_bulk(), omit selling_price and cost_price from
   * direct metadata updates so the RPC remains the single source of truth.
   */
  omitPriceAndCost?: boolean;
}

export function classifyBatchFoundationError(
  error: { code?: string; message?: string } | null | undefined
): BatchFoundationStatus {
  if (!error) return 'unknown';
  const code = (error.code ?? '').toUpperCase();
  // Transient PostgREST schema-cache outage must never be treated as a confirmed missing table.
  if (code === 'PGRST002') return 'unknown';
  if (code === 'PGRST205' || code === '42P01') return 'missing';

  const msg = (error.message ?? '').toLowerCase();
  if (
    msg.includes('medicine_batches') &&
    (msg.includes('does not exist') ||
      msg.includes('could not find') ||
      msg.includes('schema cache'))
  ) {
    return 'missing';
  }
  return 'unknown';
}

export function canAttemptPermanentDelete(
  status: BatchFoundationStatus,
  stockQuantity: number
): boolean {
  return status === 'detected' && stockQuantity <= 0;
}

export function shouldLockBatchFields(
  isEditing: boolean,
  status: BatchFoundationStatus
): boolean {
  // Fail closed: keep batch_number and expiry_date read-only on Edit Medicine
  // unless V2.03.01 is positively confirmed as 'missing' (pre-migration).
  return isEditing && status !== 'missing';
}

export function buildMedicineUpdatePayload(
  input: MedicineMetadataInput,
  options: MedicineUpdateOptions = {}
): Record<string, unknown> {
  // stock_quantity, archival columns, id, user_id, and timestamps are always
  // excluded so metadata edits can never overwrite concurrent stock/batch state.
  const payload: Record<string, unknown> = {
    name: input.name.trim(),
    generic_name: input.generic_name.trim(),
    brand: input.brand.trim(),
    category: input.category,
    strength: input.strength.trim(),
    supplier_id: input.supplier_id,
    supplier_name: input.supplier_name.trim(),
    requires_prescription: input.requires_prescription,
  };

  if (!options.omitPriceAndCost) {
    payload.selling_price = input.selling_price;
    payload.cost_price = input.cost_price;
  }

  if (!options.lockBatchFields) {
    payload.batch_number = input.batch_number.trim();
    payload.expiry_date = input.expiry_date;
  }

  return payload;
}

export function getPermanentDeleteBlockedMessage(
  status: BatchFoundationStatus,
  stockQuantity: number
): string {
  if (status === 'missing') {
    return 'Permanent deletion is disabled until the V2.03.01 database update is applied. No records were changed.';
  }
  if (status === 'unknown') {
    return 'Permanent deletion is disabled because the V2.03.01 database update could not be confirmed. Refresh and try again.';
  }
  if (stockQuantity > 0) {
    return 'This medicine still has stock and cannot be permanently deleted. Archive it instead to hide it from POS while keeping all records intact.';
  }
  return '';
}
