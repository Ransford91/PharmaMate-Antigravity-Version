export const MEDICINE_CATEGORIES = [
  'Tablets',
  'Syrup',
  'Injection',
  'Cream',
  'Antibiotic',
  'Painkiller',
  'Vitamins',
  'First Aid',
] as const;

export type MedicineCategory = (typeof MEDICINE_CATEGORIES)[number];

export const PAYMENT_METHODS = [
  'Cash',
  'MTN MoMo',
  'Telecel Cash',
  'Card',
] as const;

export type StandardPaymentMethod = (typeof PAYMENT_METHODS)[number];
export type PaymentMethod = StandardPaymentMethod | 'Credit';

export type ExpiryStatus = 'expired' | 'expiring' | 'ok';

export type SaleUnitType = 'item' | 'tablet' | 'strip' | 'pack';

export interface PharmacyProfile {
  id: string;
  pharmacy_name: string;
  pharmacist_name: string;
  license_number: string;
  phone: string;
  location: string;
  currency: string;
}

export interface Supplier {
  id: string;
  name: string;
  phone: string;
  location: string;
  created_at: string;
}

export interface Medicine {
  id: string;
  name: string;
  generic_name: string;
  brand: string;
  category: MedicineCategory;
  strength: string;
  selling_price: number;
  cost_price: number;
  stock_quantity: number;
  batch_number: string;
  expiry_date: string; // YYYY-MM-DD
  supplier_id: string | null;
  supplier_name: string;
  requires_prescription: boolean;
  break_bulk?: boolean;
  units_per_pack?: number | null;
  tablets_per_strip?: number | null;
  pack_price?: number | null;
  strip_price?: number | null;
  tablet_price?: number | null;
  pack_cost?: number | null;
  is_archived?: boolean;
  archived_at?: string | null;
  archived_reason?: string;
  created_at: string;
  updated_at?: string;
}

export interface Patient {
  id: string;
  name: string;
  phone: string;
  amount_owed: number;
  created_at: string;
}

export interface SaleItem {
  id: string;
  sale_id: string;
  medicine_id: string | null;
  medicine_name: string;
  generic_name: string;
  strength: string;
  batch_number: string;
  expiry_date: string;
  batch_id?: string | null;
  dosage_instruction: string;
  quantity: number;
  unit_price: number;
  unit_cost: number;
  cost_total?: number | null;
  line_total: number;
  requires_prescription: boolean;
  unit_type?: SaleUnitType;
  units_deducted?: number;
}

export type SaleStatus = 'completed' | 'voided';

export interface Sale {
  id: string;
  receipt_number: string;
  patient_id: string | null;
  patient_name: string;
  doctor_name: string;
  payment_method: PaymentMethod;
  is_credit: boolean;
  credit_paid: number;
  total_amount: number;
  total_profit: number;
  items_count: number;
  status?: SaleStatus;
  void_reason?: string;
  voided_at?: string | null;
  idempotency_key?: string | null;
  created_at: string;
  items: SaleItem[];
}

export type CreditPaymentType = 'initial_credit_payment' | 'credit_repayment';

export interface CreditPayment {
  id: string;
  user_id: string;
  patient_id: string;
  sale_id: string | null;
  amount: number;
  payment_type: CreditPaymentType;
  notes: string;
  idempotency_key?: string | null;
  created_at: string;
}

export interface CartItem {
  medicine: Medicine;
  quantity: number;
  dosage_instruction: string;
  sell_unit?: 'tablet' | 'strip' | 'pack';
  unit_label?: string;
  unit_price?: number;
  tablets_per_unit?: number;
}

export type StockMovementType =
  | 'sale'
  | 'sale_void'
  | 'stock_received'
  | 'manual_adjustment'
  | 'damaged'
  | 'expired'
  | 'customer_return'
  | 'initial_stock';

export interface StockMovement {
  id: string;
  user_id: string;
  medicine_id: string | null;
  medicine_name: string;
  batch_number: string;
  expiry_date: string | null;
  batch_id?: string | null;
  movement_type: StockMovementType;
  quantity_before: number;
  quantity_changed: number;
  quantity_after: number;
  reference_id: string | null;
  reference_type: string;
  reason: string;
  notes: string;
  idempotency_key?: string | null;
  created_at: string;
}

export interface MedicineBatch {
  id: string;
  user_id: string;
  medicine_id: string;
  batch_number: string;
  expiry_date: string; // YYYY-MM-DD
  quantity_received: number;
  quantity_remaining: number;
  unit_cost: number;
  total_acquisition_cost?: number | null;
  cost_remaining?: number | null;
  selling_price: number;
  supplier_id: string | null;
  supplier_name: string;
  is_opening_balance: boolean;
  idempotency_key?: string | null;
  created_at: string;
  updated_at?: string;
}

export interface AuthUser {
  id: string;
  email: string;
}
