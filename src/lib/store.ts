import {
  type AuthUser,
  type CartItem,
  type Medicine,
  type MedicineBatch,
  type Patient,
  type PaymentMethod,
  type PharmacyProfile,
  type Sale,
  type SaleItem,
  type SaleUnitType,
  type StockMovement,
  type StockMovementType,
  type Supplier,
} from '../types';
import {
  buildMedicineUpdatePayload,
  classifyBatchFoundationError,
  getPermanentDeleteBlockedMessage,
  type BatchFoundationStatus,
  type MedicineUpdateOptions,
} from './batchFoundation';
import {
  type BreakBulkValidationInput,
  validateBreakBulkInputs,
} from './breakBulk';
import {
  parsePaymentAmount,
  roundCurrency,
  validateCheckoutPayment,
} from './checkoutPayment';
import { generateReceiptNumber, getExpiryStatus } from './format';
import { createSeedDatabase, type LocalDatabase } from './localSeed';
import { isSupabaseConfigured, supabase } from './supabase';

/**
 * Checkout feature flag for Strip/Pack sales against Supabase.
 * Enabled after V2_03_03_break_bulk_support.sql was applied to production
 * (oguhlmgkkvmnifoclkfl). Individual medicines must still have break_bulk = true
 * persisted in Supabase, and callers/tests may still pass
 * `{ allowSupabaseBreakBulk: false }` as an explicit kill-switch override.
 */
export const SUPABASE_BREAK_BULK_CHECKOUT_ENABLED = true;

export const STRIP_PACK_MIGRATION_GUARD_MESSAGE =
  'Selling by Strip or Pack needs a quick Supabase database update first so receipts and stock stay accurate. Single tablets work now — ask me when you are ready to update Supabase.';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapMedicineRow(row: any): Medicine {
  return {
    id: String(row.id),
    name: String(row.name),
    generic_name: String(row.generic_name ?? ''),
    brand: String(row.brand ?? ''),
    category: row.category as Medicine['category'],
    strength: String(row.strength ?? ''),
    selling_price: Number(row.selling_price),
    cost_price: Number(row.cost_price ?? 0),
    stock_quantity: Number(row.stock_quantity),
    batch_number: String(row.batch_number ?? ''),
    expiry_date: String(row.expiry_date ?? ''),
    supplier_id: (row.supplier_id as string | null) ?? null,
    supplier_name: String(row.supplier_name ?? ''),
    requires_prescription: Boolean(row.requires_prescription),
    break_bulk: Boolean(row.break_bulk),
    units_per_pack:
      row.units_per_pack !== null && row.units_per_pack !== undefined
        ? Number(row.units_per_pack)
        : null,
    tablets_per_strip:
      row.tablets_per_strip !== null && row.tablets_per_strip !== undefined
        ? Number(row.tablets_per_strip)
        : null,
    pack_price:
      row.pack_price !== null && row.pack_price !== undefined
        ? Number(row.pack_price)
        : null,
    strip_price:
      row.strip_price !== null && row.strip_price !== undefined
        ? Number(row.strip_price)
        : null,
    tablet_price:
      row.tablet_price !== null && row.tablet_price !== undefined
        ? Number(row.tablet_price)
        : null,
    pack_cost:
      row.pack_cost !== null && row.pack_cost !== undefined
        ? Number(row.pack_cost)
        : null,
    is_archived: Boolean(row.is_archived),
    archived_at: (row.archived_at as string | null) ?? null,
    archived_reason: String(row.archived_reason ?? ''),
    created_at: String(row.created_at),
    updated_at: row.updated_at ? String(row.updated_at) : undefined,
  };
}

const LOCAL_DB_KEY = 'pharmamate_pos_local_db_v1';
const LOCAL_SESSION_KEY = 'pharmamate_pos_local_session_v1';

function readLocalDb(): LocalDatabase {
  const raw = localStorage.getItem(LOCAL_DB_KEY);
  if (raw) {
    try {
      return JSON.parse(raw) as LocalDatabase;
    } catch {
      // Fall back to fresh seed if local storage data is corrupted
    }
  }
  const seed = createSeedDatabase();
  localStorage.setItem(LOCAL_DB_KEY, JSON.stringify(seed));
  return seed;
}

function writeLocalDb(db: LocalDatabase): void {
  localStorage.setItem(LOCAL_DB_KEY, JSON.stringify(db));
}

function randomId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

// ---------------------------------------------------------------------------
// AUTH
// ---------------------------------------------------------------------------

export async function getCurrentSession(): Promise<AuthUser | null> {
  if (isSupabaseConfigured && supabase) {
    // getClaims() verifies the JWT signature (JWKS/WebCrypto for asymmetric keys,
    // or Auth server fallback for symmetric keys) and refreshes expiring tokens.
    const { data, error } = await supabase.auth.getClaims();
    if (error || !data?.claims?.sub) return null;
    return {
      id: data.claims.sub,
      email: typeof data.claims.email === 'string' ? data.claims.email : '',
    };
  }

  const raw = localStorage.getItem(LOCAL_SESSION_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

export async function signInWithEmail(email: string, password: string): Promise<AuthUser> {
  const cleanEmail = email.trim().toLowerCase();
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: cleanEmail,
      password,
    });
    if (error) throw new Error(error.message);
    if (!data.user) throw new Error('Unable to sign in. Please try again.');
    return { id: data.user.id, email: data.user.email ?? cleanEmail };
  }

  const db = readLocalDb();
  const matched = db.users.find(
    (u) => u.email.toLowerCase() === cleanEmail && u.password === password
  );
  if (!matched) {
    throw new Error('Wrong email or password.');
  }
  const user: AuthUser = { id: matched.id, email: matched.email };
  localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(user));
  return user;
}

export interface SignUpPayload {
  email: string;
  password: string;
  pharmacyName: string;
  pharmacistName: string;
  phone: string;
}

export async function signUpAccount(payload: SignUpPayload): Promise<{
  user: AuthUser | null;
  needsEmailConfirmation: boolean;
}> {
  const cleanEmail = payload.email.trim().toLowerCase();
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.auth.signUp({
      email: cleanEmail,
      password: payload.password,
      options: {
        emailRedirectTo: `${window.location.origin}/login`,
        data: {
          pharmacy_name: payload.pharmacyName.trim(),
          pharmacist_name: payload.pharmacistName.trim(),
          phone: payload.phone.trim(),
          location: 'Accra, Ghana',
        },
      },
    });
    if (error) throw new Error(error.message);
    if (!data.session || !data.user) {
      return { user: null, needsEmailConfirmation: true };
    }
    return {
      user: { id: data.user.id, email: data.user.email ?? cleanEmail },
      needsEmailConfirmation: false,
    };
  }

  const db = readLocalDb();
  if (db.users.some((u) => u.email.toLowerCase() === cleanEmail)) {
    throw new Error('An account with this email already exists.');
  }
  const id = randomId('usr');
  db.users.push({ id, email: cleanEmail, password: payload.password });
  db.profiles[id] = {
    id,
    pharmacy_name: payload.pharmacyName.trim(),
    pharmacist_name: payload.pharmacistName.trim(),
    license_number: '',
    phone: payload.phone.trim(),
    location: 'Accra, Ghana',
    currency: 'GH¢',
  };
  writeLocalDb(db);
  const user: AuthUser = { id, email: cleanEmail };
  localStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(user));
  return { user, needsEmailConfirmation: false };
}

export async function signOutAccount(): Promise<void> {
  if (isSupabaseConfigured && supabase) {
    await supabase.auth.signOut();
    return;
  }
  localStorage.removeItem(LOCAL_SESSION_KEY);
}

// ---------------------------------------------------------------------------
// LOAD ALL DATA FOR CURRENT PHARMACY
// ---------------------------------------------------------------------------

export interface PharmacyWorkspaceData {
  profile: PharmacyProfile;
  suppliers: Supplier[];
  medicines: Medicine[];
  patients: Patient[];
  sales: Sale[];
}

export async function loadWorkspaceData(userId: string): Promise<PharmacyWorkspaceData> {
  if (isSupabaseConfigured && supabase) {
    const [profileRes, suppliersRes, medicinesRes, patientsRes, salesRes, saleItemsRes] =
      await Promise.all([
        supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
        supabase.from('suppliers').select('*').order('name', { ascending: true }),
        supabase.from('medicines').select('*').order('name', { ascending: true }),
        supabase.from('patients').select('*').order('name', { ascending: true }),
        supabase.from('sales').select('*').order('created_at', { ascending: false }),
        supabase.from('sale_items').select('*'),
      ]);

    if (profileRes.error) throw new Error(profileRes.error.message);
    if (suppliersRes.error) throw new Error(suppliersRes.error.message);
    if (medicinesRes.error) throw new Error(medicinesRes.error.message);
    if (patientsRes.error) throw new Error(patientsRes.error.message);
    if (salesRes.error) throw new Error(salesRes.error.message);
    if (saleItemsRes.error) throw new Error(saleItemsRes.error.message);

    let profile: PharmacyProfile;
    if (profileRes.data) {
      profile = {
        id: profileRes.data.id,
        pharmacy_name: profileRes.data.pharmacy_name ?? 'My Pharmacy',
        pharmacist_name: profileRes.data.pharmacist_name ?? '',
        license_number: profileRes.data.license_number ?? '',
        phone: profileRes.data.phone ?? '',
        location: profileRes.data.location ?? 'Accra, Ghana',
        currency: 'GH¢',
      };
    } else {
      profile = {
        id: userId,
        pharmacy_name: 'My Pharmacy',
        pharmacist_name: '',
        license_number: '',
        phone: '',
        location: 'Accra, Ghana',
        currency: 'GH¢',
      };
    }

    const itemsBySaleId = new Map<string, SaleItem[]>();
    for (const row of saleItemsRes.data ?? []) {
      const item: SaleItem = {
        id: row.id,
        sale_id: row.sale_id,
        medicine_id: row.medicine_id,
        medicine_name: row.medicine_name,
        generic_name: row.generic_name ?? '',
        strength: row.strength ?? '',
        batch_number: row.batch_number,
        expiry_date: row.expiry_date,
        batch_id: row.batch_id ?? null,
        dosage_instruction: row.dosage_instruction ?? '',
        quantity: Number(row.quantity),
        unit_price: Number(row.unit_price),
        unit_cost: Number(row.unit_cost),
        cost_total:
          row.cost_total !== null && row.cost_total !== undefined
            ? Number(row.cost_total)
            : null,
        line_total: Number(row.line_total),
        requires_prescription: Boolean(row.requires_prescription),
        unit_type: (row.unit_type as SaleUnitType | undefined) ?? 'item',
        units_deducted:
          row.units_deducted !== null && row.units_deducted !== undefined
            ? Number(row.units_deducted)
            : Number(row.quantity),
      };
      const existing = itemsBySaleId.get(item.sale_id) ?? [];
      existing.push(item);
      itemsBySaleId.set(item.sale_id, existing);
    }

    const sales: Sale[] = (salesRes.data ?? []).map((row) => ({
      id: row.id,
      receipt_number: row.receipt_number,
      patient_id: row.patient_id,
      patient_name: row.patient_name ?? 'Walk-in Customer',
      doctor_name: row.doctor_name ?? '',
      payment_method: row.payment_method as PaymentMethod,
      is_credit: Boolean(row.is_credit),
      credit_paid: Number(row.credit_paid ?? 0),
      total_amount: Number(row.total_amount ?? 0),
      total_profit: Number(row.total_profit ?? 0),
      items_count: Number(row.items_count ?? 0),
      status: row.status === 'voided' ? 'voided' : 'completed',
      void_reason: row.void_reason ?? '',
      voided_at: row.voided_at ?? null,
      created_at: row.created_at,
      items: itemsBySaleId.get(row.id) ?? [],
    }));

    const medicines: Medicine[] = (medicinesRes.data ?? []).map((row) =>
      mapMedicineRow(row)
    );

    const suppliers: Supplier[] = (suppliersRes.data ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      phone: row.phone,
      location: row.location ?? '',
      created_at: row.created_at,
    }));

    const patients: Patient[] = (patientsRes.data ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      phone: row.phone ?? '',
      amount_owed: Number(row.amount_owed ?? 0),
      created_at: row.created_at,
    }));

    return { profile, suppliers, medicines, patients, sales };
  }

  const db = readLocalDb();
  const profile = db.profiles[userId] ?? {
    id: userId,
    pharmacy_name: 'Osu Grace Pharmacy',
    pharmacist_name: '',
    license_number: '',
    phone: '',
    location: 'Accra, Ghana',
    currency: 'GH¢',
  };

  return {
    profile,
    suppliers: [...db.suppliers].sort((a, b) => a.name.localeCompare(b.name)),
    medicines: [...db.medicines].sort((a, b) => a.name.localeCompare(b.name)),
    patients: [...db.patients].sort((a, b) => a.name.localeCompare(b.name)),
    sales: [...db.sales].sort((a, b) => b.created_at.localeCompare(a.created_at)),
  };
}

// ---------------------------------------------------------------------------
// SETTINGS / PROFILE
// ---------------------------------------------------------------------------

export async function savePharmacyProfile(
  profile: PharmacyProfile
): Promise<PharmacyProfile> {
  const clean: PharmacyProfile = {
    ...profile,
    pharmacy_name: profile.pharmacy_name.trim(),
    pharmacist_name: profile.pharmacist_name.trim(),
    license_number: profile.license_number.trim(),
    phone: profile.phone.trim(),
    location: profile.location.trim(),
    currency: 'GH¢',
  };

  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('profiles')
      .upsert(clean, { onConflict: 'id' })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return {
      id: data.id,
      pharmacy_name: data.pharmacy_name,
      pharmacist_name: data.pharmacist_name ?? '',
      license_number: data.license_number ?? '',
      phone: data.phone ?? '',
      location: data.location ?? '',
      currency: 'GH¢',
    };
  }

  const db = readLocalDb();
  db.profiles[clean.id] = clean;
  writeLocalDb(db);
  return clean;
}

// ---------------------------------------------------------------------------
// MEDICINES
// ---------------------------------------------------------------------------

export type MedicineInput = Omit<Medicine, 'id' | 'created_at' | 'updated_at'>;

export async function addMedicine(
  input: MedicineInput,
  idempotencyKey?: string
): Promise<Medicine> {
  const cleanName = input.name.trim();
  const cleanGeneric = input.generic_name.trim();
  const cleanBrand = input.brand.trim();
  const cleanStrength = input.strength.trim();
  const cleanBatch = input.batch_number.trim();
  const cleanSupplierName = input.supplier_name.trim();

  if (!cleanName) throw new Error('Medicine Name is required.');
  if (!cleanGeneric) throw new Error('Generic Name is required.');
  if (!cleanBatch) throw new Error('Batch Number is required.');
  if (!input.expiry_date) throw new Error('Expiry Date is required.');
  if (!Number.isFinite(input.selling_price) || input.selling_price < 0) {
    throw new Error('Selling price must be 0 or more.');
  }
  if (!Number.isFinite(input.cost_price) || input.cost_price < 0) {
    throw new Error('Cost price must be 0 or more.');
  }
  if (!Number.isInteger(input.stock_quantity) || input.stock_quantity < 0) {
    throw new Error('Opening stock quantity must be a whole number of 0 or more.');
  }

  const cleanKey = idempotencyKey?.trim() || createMovementIdempotencyKey('create_med');
  if (cleanKey.length < 8 || cleanKey.length > 128) {
    throw new Error('Idempotency key must be between 8 and 128 characters.');
  }
  if (/[\s\x00-\x1f\x7f]/.test(cleanKey) || /:part:\d+$/.test(cleanKey)) {
    throw new Error('Invalid idempotency key format.');
  }

  if (isSupabaseConfigured && supabase) {
    const { data: rpcData, error: rpcError } = await supabase.rpc(
      'create_medicine_with_opening_stock',
      {
        p_name: cleanName,
        p_generic_name: cleanGeneric,
        p_brand: cleanBrand,
        p_category: input.category,
        p_strength: cleanStrength,
        p_selling_price: input.selling_price,
        p_cost_price: input.cost_price,
        p_initial_stock: input.stock_quantity,
        p_batch_number: cleanBatch,
        p_expiry_date: input.expiry_date,
        p_supplier_id: input.supplier_id,
        p_supplier_name: cleanSupplierName,
        p_requires_prescription: input.requires_prescription,
        p_idempotency_key: cleanKey,
      }
    );

    if (rpcError) {
      if (
        isRpcUnavailableOrSchemaCacheError(
          rpcError,
          'create_medicine_with_opening_stock'
        )
      ) {
        throw new Error(
          'Medicine creation was not completed through the protected RPC (create_medicine_with_opening_stock) because it is unavailable or the database API schema cache is out of date. No medicine was saved. Please refresh the page and try again after the database API schema cache is updated.'
        );
      }
      throw new Error(rpcError.message);
    }

    if (!rpcData || typeof rpcData !== 'object') {
      throw new Error('Medicine creation did not return the saved medicine record.');
    }
    return mapMedicineRow(rpcData);
  }

  const db = readLocalDb();
  db.medicine_batches = db.medicine_batches ?? [];
  const normText = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
  const normPrice = (v: number) => Number(v.toFixed(2));
  const localReqSnapshotsKey = 'pharmamate_local_med_create_snapshots_v1';
  let snapshots: Array<Record<string, unknown>> = [];
  try {
    const rawSnap = localStorage.getItem(localReqSnapshotsKey);
    if (rawSnap) snapshots = JSON.parse(rawSnap) as Array<Record<string, unknown>>;
  } catch {
    snapshots = [];
  }
  const existingSnap = snapshots.find((s) => s.idempotency_key === cleanKey);
  if (existingSnap) {
    const matches =
      normText(existingSnap.req_name as string) === normText(cleanName) &&
      normText(existingSnap.req_generic_name as string) === normText(cleanGeneric) &&
      normText(existingSnap.req_brand as string) === normText(cleanBrand) &&
      existingSnap.req_category === input.category &&
      normText(existingSnap.req_strength as string) === normText(cleanStrength) &&
      normPrice(Number(existingSnap.req_selling_price)) === normPrice(input.selling_price) &&
      normPrice(Number(existingSnap.req_cost_price)) === normPrice(input.cost_price) &&
      Number(existingSnap.req_initial_stock) === input.stock_quantity &&
      normText(existingSnap.req_batch_number as string) === normText(cleanBatch) &&
      existingSnap.req_expiry_date === input.expiry_date &&
      ((existingSnap.req_supplier_id as string | null) ?? null) === (input.supplier_id ?? null) &&
      normText(existingSnap.req_supplier_name as string) === normText(cleanSupplierName) &&
      Boolean(existingSnap.req_requires_prescription) === Boolean(input.requires_prescription);
    if (!matches) {
      throw new Error('Idempotency key was already used with different medicine details.');
    }
    const existingMed = db.medicines.find((m) => m.id === existingSnap.medicine_id);
    if (!existingMed) {
      throw new Error('Idempotency key conflict: original medicine record no longer exists.');
    }
    return existingMed;
  }

  const createdAt = new Date().toISOString();
  const created: Medicine = {
    ...input,
    id: randomId('med'),
    name: cleanName,
    generic_name: cleanGeneric,
    brand: cleanBrand,
    strength: cleanStrength,
    batch_number: cleanBatch,
    supplier_name: cleanSupplierName,
    is_archived: false,
    archived_at: null,
    archived_reason: '',
    created_at: createdAt,
  };
  db.medicines.push(created);

  const openingBatch: MedicineBatch = {
    id: randomId('bat'),
    user_id: 'local-pharmacist-1',
    medicine_id: created.id,
    batch_number: cleanBatch || 'OPENING-BATCH',
    expiry_date: created.expiry_date,
    quantity_received: created.stock_quantity,
    quantity_remaining: created.stock_quantity,
    unit_cost: created.cost_price,
    selling_price: created.selling_price,
    supplier_id: created.supplier_id,
    supplier_name: created.supplier_name,
    is_opening_balance: true,
    idempotency_key: `opening_batch:${created.id}`,
    created_at: createdAt,
    updated_at: createdAt,
  };
  db.medicine_batches.push(openingBatch);
  snapshots.push({
    idempotency_key: cleanKey,
    medicine_id: created.id,
    req_name: cleanName,
    req_generic_name: cleanGeneric,
    req_brand: cleanBrand,
    req_category: input.category,
    req_strength: cleanStrength,
    req_selling_price: normPrice(input.selling_price),
    req_cost_price: normPrice(input.cost_price),
    req_initial_stock: input.stock_quantity,
    req_batch_number: cleanBatch,
    req_expiry_date: input.expiry_date,
    req_supplier_id: input.supplier_id ?? null,
    req_supplier_name: cleanSupplierName,
    req_requires_prescription: Boolean(input.requires_prescription),
    created_at: createdAt,
  });
  localStorage.setItem(localReqSnapshotsKey, JSON.stringify(snapshots));

  if (created.stock_quantity > 0) {
    db.stock_movements = db.stock_movements ?? [];
    db.stock_movements.unshift({
      id: randomId('sm'),
      user_id: 'local-pharmacist-1',
      medicine_id: created.id,
      batch_id: openingBatch.id,
      medicine_name: created.name,
      batch_number: created.batch_number,
      expiry_date: created.expiry_date,
      movement_type: 'initial_stock',
      quantity_before: 0,
      quantity_changed: created.stock_quantity,
      quantity_after: created.stock_quantity,
      reference_id: created.id,
      reference_type: 'medicine',
      reason: 'Opening stock for new batch',
      notes: '',
      idempotency_key: `initial_stock:${created.id}`,
      created_at: createdAt,
    });
  }
  writeLocalDb(db);
  return created;
}

export async function updateMedicine(
  id: string,
  input: MedicineInput,
  options: MedicineUpdateOptions = {}
): Promise<Medicine> {
  if (isSupabaseConfigured && supabase) {
    const updatePayload = buildMedicineUpdatePayload(input, options);
    const { data, error } = await supabase
      .from('medicines')
      .update(updatePayload)
      .eq('id', id)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return mapMedicineRow(data);
  }

  const db = readLocalDb();
  const idx = db.medicines.findIndex((m) => m.id === id);
  if (idx === -1) throw new Error('Medicine not found');
  const existing = db.medicines[idx];
  const updated: Medicine = {
    ...existing,
    ...input,
    name: input.name.trim(),
    generic_name: input.generic_name.trim(),
    brand: input.brand.trim(),
    strength: input.strength.trim(),
    // Preserve aggregate stock on metadata edits; stock changes go through adjustMedicineStock.
    stock_quantity: existing.stock_quantity,
    selling_price: options.omitPriceAndCost
      ? existing.selling_price
      : input.selling_price,
    cost_price: options.omitPriceAndCost
      ? existing.cost_price
      : input.cost_price,
    batch_number: options.lockBatchFields
      ? existing.batch_number
      : input.batch_number.trim(),
    expiry_date: options.lockBatchFields ? existing.expiry_date : input.expiry_date,
    supplier_name: input.supplier_name.trim(),
    updated_at: new Date().toISOString(),
  };
  db.medicines[idx] = updated;
  writeLocalDb(db);
  return updated;
}

export interface CreateBreakBulkMedicineInput {
  name: string;
  generic_name: string;
  brand: string;
  category: Medicine['category'];
  strength: string;
  stock_quantity: number;
  batch_number: string;
  expiry_date: string;
  supplier_id: string | null;
  supplier_name: string;
  requires_prescription: boolean;
  unitsPerPack: number;
  tabletsPerStrip: number;
  packPrice: number;
  stripPrice: number;
  tabletPrice: number;
  packCost: number | null;
}

/**
 * H1: Atomic new Break-Bulk medicine creation.
 * In Supabase mode, executes opening-stock creation AND Break-Bulk setup inside
 * ONE atomic SECURITY DEFINER RPC (public.create_medicine_with_break_bulk) with
 * zero fallback to partial two-step writes or direct table INSERTs.
 */
export async function addBreakBulkMedicine(
  input: CreateBreakBulkMedicineInput,
  idempotencyKey?: string
): Promise<Medicine> {
  const unitsPerPack = Number(input.unitsPerPack);
  const tabletsPerStrip = Number(input.tabletsPerStrip);
  if (!Number.isInteger(unitsPerPack) || unitsPerPack <= 0) {
    throw new Error('Tablets in 1 Pack must be a positive whole number.');
  }
  if (!Number.isInteger(tabletsPerStrip) || tabletsPerStrip <= 0) {
    throw new Error('Tablets per Strip must be a positive whole number.');
  }
  if (tabletsPerStrip > unitsPerPack || unitsPerPack % tabletsPerStrip !== 0) {
    throw new Error(
      `Tablets in 1 Pack (${unitsPerPack}) must divide evenly by Tablets per Strip (${tabletsPerStrip}).`
    );
  }
  const check = validateBreakBulkInputs({
    packPrice: Number(input.packPrice),
    tabletsInPack: unitsPerPack,
    stripsInPack: unitsPerPack / tabletsPerStrip,
    stripPrice: Number(input.stripPrice),
    tabletPrice: Number(input.tabletPrice),
    packCost: input.packCost !== null ? Number(input.packCost) : null,
  });
  if (!check.valid) {
    throw new Error(check.error);
  }

  const cleanKey = (idempotencyKey ?? '').trim() || createMovementIdempotencyKey('create_med');
  const cleanName = input.name.trim();
  const cleanGeneric = input.generic_name.trim();
  const cleanBrand = input.brand.trim();
  const cleanStrength = input.strength.trim();
  const cleanBatch = input.batch_number.trim();
  const cleanSupplierName = input.supplier_name.trim();
  const initialStock = Math.max(0, Math.round(Number(input.stock_quantity) || 0));

  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.rpc('create_medicine_with_break_bulk', {
      p_name: cleanName,
      p_generic_name: cleanGeneric,
      p_brand: cleanBrand,
      p_category: input.category,
      p_strength: cleanStrength,
      p_initial_stock: initialStock,
      p_batch_number: cleanBatch,
      p_expiry_date: input.expiry_date,
      p_supplier_id: input.supplier_id,
      p_supplier_name: cleanSupplierName,
      p_requires_prescription: Boolean(input.requires_prescription),
      p_idempotency_key: cleanKey,
      p_units_per_pack: unitsPerPack,
      p_tablets_per_strip: tabletsPerStrip,
      p_pack_price: roundCurrency(Number(input.packPrice)),
      p_strip_price: roundCurrency(Number(input.stripPrice)),
      p_tablet_price: roundCurrency(Number(input.tabletPrice)),
      p_pack_cost: input.packCost !== null ? roundCurrency(Number(input.packCost)) : null,
    });
    if (error) {
      if (isRpcUnavailableOrSchemaCacheError(error, 'create_medicine_with_break_bulk')) {
        throw new Error(
          'Creating Break-Bulk (Strip/Pack) medicines requires the V2.03.03 Supabase database update to be applied first. No medicine was saved.'
        );
      }
      throw new Error(error.message);
    }
    if (!data || typeof data !== 'object') {
      throw new Error('Break-Bulk medicine creation did not return the saved medicine record.');
    }
    return mapMedicineRow(data);
  }

  // Local mode: validate first, check cross-RPC idempotency before creating,
  // then persist medicine + Break-Bulk atomically (opening batch already holds
  // per-tablet tabletCost and tabletPrice).
  const packCostVal = input.packCost !== null ? roundCurrency(Number(input.packCost)) : null;
  const tabletCost = check.tabletCost ?? 0;

  // HIGH-2: Check local creation snapshots BEFORE calling addMedicine so a key
  // previously used to create an ordinary medicine can NEVER hijack/mutate it.
  let keyExistedBefore = false;
  try {
    const rawSnap = localStorage.getItem('pharmamate_local_med_create_snapshots_v1');
    if (rawSnap) {
      const snaps = JSON.parse(rawSnap) as Array<Record<string, unknown>>;
      const priorSnap = snaps.find((s) => s.idempotency_key === cleanKey);
      if (priorSnap) {
        keyExistedBefore = true;
        const priorMed = readLocalDb().medicines.find((m) => m.id === priorSnap.medicine_id);
        if (priorMed && !priorMed.break_bulk) {
          throw new Error(
            'Idempotency key conflict: this creation key was already used to create an ordinary medicine.'
          );
        }
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('Idempotency key conflict')) {
      throw err;
    }
  }

  const created = await addMedicine(
    {
      name: cleanName,
      generic_name: cleanGeneric,
      brand: cleanBrand,
      category: input.category,
      strength: cleanStrength,
      selling_price: roundCurrency(Number(input.tabletPrice)),
      cost_price: tabletCost,
      stock_quantity: initialStock,
      batch_number: cleanBatch,
      expiry_date: input.expiry_date,
      supplier_id: input.supplier_id,
      supplier_name: cleanSupplierName,
      requires_prescription: Boolean(input.requires_prescription),
    },
    cleanKey
  );

  if (keyExistedBefore && !created.break_bulk) {
    throw new Error(
      'Idempotency key conflict: this creation key was already used to create an ordinary medicine.'
    );
  }

  if (created.break_bulk) {
    const existingPackCost =
      created.pack_cost !== null && created.pack_cost !== undefined
        ? roundCurrency(Number(created.pack_cost))
        : null;
    if (
      created.units_per_pack !== unitsPerPack ||
      created.tablets_per_strip !== tabletsPerStrip ||
      created.pack_price !== roundCurrency(Number(input.packPrice)) ||
      created.strip_price !== roundCurrency(Number(input.stripPrice)) ||
      created.tablet_price !== roundCurrency(Number(input.tabletPrice)) ||
      existingPackCost !== packCostVal
    ) {
      throw new Error(
        'Idempotency key conflict: this creation key was already used with different Break-Bulk settings.'
      );
    }
    return created;
  }

  const db = readLocalDb();
  const med = db.medicines.find((m) => m.id === created.id);
  if (!med) {
    throw new Error('Newly created medicine could not be locked for Break-Bulk configuration.');
  }
  med.break_bulk = true;
  med.units_per_pack = unitsPerPack;
  med.tablets_per_strip = tabletsPerStrip;
  med.pack_price = roundCurrency(Number(input.packPrice));
  med.strip_price = roundCurrency(Number(input.stripPrice));
  med.tablet_price = roundCurrency(Number(input.tabletPrice));
  med.pack_cost = packCostVal;
  med.selling_price = med.tablet_price;
  med.cost_price = tabletCost;
  med.updated_at = new Date().toISOString();

  if (packCostVal !== null) {
    const initialAcqCost = roundCurrency((packCostVal * initialStock) / unitsPerPack);
    db.medicine_batches = db.medicine_batches ?? [];
    for (const batch of db.medicine_batches) {
      if (batch.medicine_id === med.id && batch.is_opening_balance) {
        batch.total_acquisition_cost = initialAcqCost;
        batch.cost_remaining = initialAcqCost;
        batch.updated_at = med.updated_at;
      }
    }
  }
  writeLocalDb(db);
  return med;
}

/**
 * MEDIUM-3: Local simulation parity helper matching PostgreSQL
 * private.sync_medicine_from_batches(user_id, medicine_id).
 * Recomputes medicines.stock_quantity = SUM(medicine_batches.quantity_remaining)
 * and keeps display batch_number / expiry_date aligned with FEFO priority:
 *   0) open non-expired (earliest expiry)
 *   1) open expired (earliest expiry)
 *   2) depleted (most recently created)
 */
function syncLocalMedicineFromBatches(db: LocalDatabase, med: Medicine): number {
  const todayStr = new Date().toISOString().slice(0, 10);
  const medBatches = (db.medicine_batches ?? []).filter((b) => b.medicine_id === med.id);
  const totalRemaining = medBatches.reduce((sum, b) => sum + b.quantity_remaining, 0);
  med.stock_quantity = totalRemaining;

  if (medBatches.length > 0) {
    const sorted = medBatches.slice().sort((a, b) => {
      const rank = (x: MedicineBatch) =>
        x.quantity_remaining > 0 && x.expiry_date >= todayStr
          ? 0
          : x.quantity_remaining > 0
            ? 1
            : 2;
      const rDiff = rank(a) - rank(b);
      if (rDiff !== 0) return rDiff;
      if (a.quantity_remaining > 0 && b.quantity_remaining > 0) {
        const expDiff = a.expiry_date.localeCompare(b.expiry_date);
        if (expDiff !== 0) return expDiff;
      }
      const createdDiff = b.created_at.localeCompare(a.created_at);
      if (createdDiff !== 0) return createdDiff;
      return a.id.localeCompare(b.id);
    });
    med.batch_number = sorted[0].batch_number;
    med.expiry_date = sorted[0].expiry_date;
  }

  return totalRemaining;
}

/**
 * HIGH-3: Computes added acquisition cost for customer_return and positive
 * manual_adjustment using the TARGET BATCH'S OWN recorded acquisition cost
 * basis (never overwriting an older batch's basis with a newer medicine-level
 * pack_cost after a supplier price increase).
 * Expects `batchQtyBefore` and `batchCostRemainingBefore` BEFORE quantity delta.
 */
function computeLocalBatchOwnedAddedCost(
  med: Medicine,
  batch: MedicineBatch,
  quantityAdded: number,
  movementType: string
): number {
  const batchQtyBefore = batch.quantity_remaining;
  const batchCostBefore = batch.cost_remaining ?? 0;

  if (batchQtyBefore > 0) {
    let added = roundCurrency((batchCostBefore * quantityAdded) / batchQtyBefore);
    if (
      movementType === 'customer_return' &&
      batch.total_acquisition_cost !== null &&
      batch.total_acquisition_cost !== undefined &&
      batchQtyBefore + quantityAdded === batch.quantity_received &&
      Math.abs(roundCurrency(batchCostBefore + added) - batch.total_acquisition_cost) <= 0.02
    ) {
      added = Math.max(0, roundCurrency(batch.total_acquisition_cost - batchCostBefore));
    }
    return added;
  }

  if (
    batch.total_acquisition_cost !== null &&
    batch.total_acquisition_cost !== undefined &&
    batch.quantity_received > 0 &&
    Math.abs(roundCurrency(batch.total_acquisition_cost / batch.quantity_received) - batch.unit_cost) <= 0.02
  ) {
    return roundCurrency((batch.total_acquisition_cost * quantityAdded) / batch.quantity_received);
  }

  if (batch.unit_cost > 0) {
    return roundCurrency(batch.unit_cost * quantityAdded);
  }

  if (
    med.break_bulk &&
    med.pack_cost !== null &&
    med.pack_cost !== undefined &&
    (med.units_per_pack ?? 0) > 0
  ) {
    return roundCurrency((med.pack_cost * quantityAdded) / Number(med.units_per_pack));
  }

  return roundCurrency(batch.unit_cost * quantityAdded);
}

export interface UpdateBreakBulkMedicineInput {
  medicineId: string;
  name: string;
  generic_name: string;
  brand: string;
  category: Medicine['category'];
  strength: string;
  supplier_id: string | null;
  supplier_name: string;
  requires_prescription: boolean;
  breakBulk: boolean;
  unitsPerPack?: number | null;
  tabletsPerStrip?: number | null;
  packPrice?: number | null;
  stripPrice?: number | null;
  tabletPrice?: number | null;
  packCost?: number | null;
  ordinarySellingPrice?: number | null;
  ordinaryCostPrice?: number | null;
  targetStockQuantity?: number | null;
  stockAdjustmentReason?: string;
  idempotencyKey?: string | null;
}

export interface UpdateBreakBulkMedicineOptions {
  /**
   * Test-only hook for local mode to simulate a mid-transaction failure at
   * any stage and verify complete rollback with zero partial mutations.
   */
  simulateFailureAtStage?: 'config' | 'metadata' | 'stock';
}

function applyLocalBreakBulkConfigToDb(
  db: LocalDatabase,
  input: ConfigureBreakBulkInput
): Medicine {
  const med = db.medicines.find((m) => m.id === input.medicineId);
  if (!med) throw new Error('Medicine not found in this pharmacy.');

  db.medicine_batches = db.medicine_batches ?? [];
  const medBatches = db.medicine_batches.filter((b) => b.medicine_id === med.id);
  const openBatches = medBatches.filter((b) => b.quantity_remaining > 0);
  const openBatchStock = openBatches.reduce((sum, b) => sum + b.quantity_remaining, 0);
  const hasOpenBatchCost = openBatches.some((b) => (b.unit_cost ?? 0) > 0);
  const distinctOpenCosts = Array.from(
    new Set(openBatches.map((b) => roundCurrency(b.unit_cost ?? 0)))
  ).sort((a, b) => a - b);

  // M3: Refuse disabling Break-Bulk while open tablet stock remains
  if (!input.breakBulk) {
    if (med.break_bulk && (med.stock_quantity > 0 || openBatchStock > 0)) {
      const remaining = Math.max(med.stock_quantity, openBatchStock);
      throw new Error(
        `Cannot disable Break-Bulk while ${remaining} tablet(s) remain in open stock. Sell or reconcile the remaining tablet stock to 0 first so pack/item pricing and batch costs are not silently reinterpreted.`
      );
    }
    med.break_bulk = false;
    med.units_per_pack = null;
    med.tablets_per_strip = null;
    med.pack_price = null;
    med.strip_price = null;
    med.tablet_price = null;
    med.pack_cost = null;
    med.updated_at = new Date().toISOString();
    return med;
  }

  const unitsPerPack = Number(input.unitsPerPack);
  const tabletsPerStrip = Number(input.tabletsPerStrip);
  const packPrice = roundCurrency(Number(input.packPrice));
  const stripPrice = roundCurrency(Number(input.stripPrice));
  const tabletPrice = roundCurrency(Number(input.tabletPrice));
  const wasBreakBulk = Boolean(med.break_bulk);
  const hasExplicitPackCost = input.packCost !== undefined && input.packCost !== null;
  const packCost = hasExplicitPackCost ? roundCurrency(Number(input.packCost)) : null;

  let tabletCost: number;
  let convertOpenBatchCosts = false;

  // Issue 2: Strict batch acquisition cost preservation policy
  if (wasBreakBulk) {
    if (packCost !== null) {
      tabletCost = roundCurrency(packCost / unitsPerPack);
    } else if (
      med.units_per_pack &&
      med.units_per_pack !== unitsPerPack &&
      ((med.cost_price ?? 0) > 0 || hasOpenBatchCost)
    ) {
      throw new Error(
        'Please re-confirm Pack Cost Price (GH¢) when changing Tablets in 1 Pack so default per-tablet cost remains accurate.'
      );
    } else {
      tabletCost = roundCurrency(med.cost_price ?? 0);
    }
    // NEVER overwrite existing Break-Bulk batch acquisition costs!
    convertOpenBatchCosts = false;
  } else {
    // Initial Ordinary -> Break-Bulk conversion
    if (med.stock_quantity !== openBatchStock) {
      throw new Error(
        `Cannot safely convert to Break-Bulk because medicine stock (${med.stock_quantity}) does not match batch total (${openBatchStock}). Reconcile stock first.`
      );
    }
    if (openBatchStock > 0) {
      if (packCost === null || packCost <= 0) {
        throw new Error(
          `Cannot convert to Break-Bulk while ${openBatchStock} open unit(s) remain without a valid Pack Cost Price (GH¢). Confirm the original Pack Cost Price matching open stock, or reconcile open stock to 0 first.`
        );
      }
      if (distinctOpenCosts.length > 1) {
        throw new Error(
          `Cannot safely convert to Break-Bulk because open batches have different acquisition costs (GH¢ ${distinctOpenCosts[0].toFixed(2)} to GH¢ ${distinctOpenCosts[distinctOpenCosts.length - 1].toFixed(2)}). Sell or reconcile open stock to 0 first so individual batch costs are not guessed.`
        );
      }
      const singleOpenCost = distinctOpenCosts[0] ?? 0;
      if (singleOpenCost <= 0) {
        throw new Error(
          'Cannot safely convert to Break-Bulk because existing open stock has no recorded acquisition cost (GH¢ 0.00). Reconcile open stock to 0 or record the original cost basis first instead of guessing.'
        );
      }
      if (singleOpenCost !== packCost) {
        throw new Error(
          `Cannot safely convert to Break-Bulk because existing open batch cost (GH¢ ${singleOpenCost.toFixed(2)}) does not match the entered Pack Cost Price (GH¢ ${packCost.toFixed(2)}). Enter the exact original Pack Cost Price or reconcile open stock to 0 first.`
        );
      }
      if (openBatchStock * unitsPerPack > 2147483647) {
        throw new Error(
          `Converted tablet quantity (${openBatchStock} packs x ${unitsPerPack} tablets/pack) exceeds maximum supported integer stock.`
        );
      }
      tabletCost = roundCurrency(singleOpenCost / unitsPerPack);
      convertOpenBatchCosts = true;
    } else {
      if (packCost !== null) {
        tabletCost = roundCurrency(packCost / unitsPerPack);
      } else if ((med.cost_price ?? 0) > 0) {
        throw new Error(
          'Please enter Pack Cost Price (GH¢) when converting an existing medicine with a cost price to Break-Bulk so default per-tablet cost remains accurate.'
        );
      } else {
        tabletCost = 0;
      }
      convertOpenBatchCosts = false;
    }
  }

  med.break_bulk = true;
  med.units_per_pack = unitsPerPack;
  med.tablets_per_strip = tabletsPerStrip;
  med.pack_price = packPrice;
  med.strip_price = stripPrice;
  med.tablet_price = tabletPrice;
  if (packCost !== null) {
    med.pack_cost = packCost;
  }
  med.selling_price = tabletPrice;
  if (packCost !== null || !wasBreakBulk) {
    med.cost_price = tabletCost;
  }
  med.updated_at = new Date().toISOString();

  // Explicit atomic per-batch unit-of-measure conversion (packs -> base tablets):
  //   * Converts every open batch's quantity_remaining using unitsPerPack.
  //   * Preserves exact combined acquisition cost on every converted batch.
  //   * Keeps quantity_received unchanged and logs manual_adjustment with
  //     reference_type = 'unit_conversion' (NEVER 'stock_received').
  //   * Leaves depleted batches (quantity_remaining = 0) completely untouched.
  const singleOpenCostForConv = distinctOpenCosts[0] ?? 0;
  if (convertOpenBatchCosts) {
    db.stock_movements = db.stock_movements ?? [];
    const orderedOpenBatches = openBatches
      .slice()
      .sort(
        (a, b) =>
          a.expiry_date.localeCompare(b.expiry_date) ||
          a.created_at.localeCompare(b.created_at) ||
          a.id.localeCompare(b.id)
      );

    for (const batch of orderedOpenBatches) {
      const oldPacks = batch.quantity_remaining;
      const newTablets = oldPacks * unitsPerPack;
      const batchDelta = newTablets - oldPacks;
      const exactBatchAcq = roundCurrency(
        batch.cost_remaining !== null && batch.cost_remaining !== undefined
          ? batch.cost_remaining
          : oldPacks * singleOpenCostForConv
      );

      if (batchDelta > 0) {
        const aggBefore = med.stock_quantity;
        batch.quantity_remaining = newTablets;
        med.stock_quantity = medBatches.reduce((s, b) => s + b.quantity_remaining, 0);
        db.stock_movements.unshift({
          id: randomId('sm'),
          user_id: 'local-pharmacist-1',
          medicine_id: med.id,
          batch_id: batch.id,
          medicine_name: med.name,
          batch_number: batch.batch_number,
          expiry_date: batch.expiry_date,
          movement_type: 'manual_adjustment',
          quantity_before: aggBefore,
          quantity_changed: batchDelta,
          quantity_after: med.stock_quantity,
          reference_id: med.id,
          reference_type: 'unit_conversion',
          reason: `Break-Bulk unit conversion: ${oldPacks} pack${oldPacks === 1 ? '' : 's'} -> ${newTablets} tablets (${unitsPerPack} tablets/pack)`,
          notes: `Converted batch ${batch.batch_number} from packs to base tablets (exact acquisition cost preserved: GH¢ ${exactBatchAcq.toFixed(2)}; not a new purchase)`,
          idempotency_key: null,
          created_at: med.updated_at,
        });
      }

      batch.selling_price = tabletPrice;
      batch.unit_cost = tabletCost;
      batch.total_acquisition_cost = exactBatchAcq;
      batch.cost_remaining = exactBatchAcq;
      batch.updated_at = med.updated_at;
    }
  } else {
    for (const batch of openBatches) {
      batch.selling_price = tabletPrice;
      batch.updated_at = med.updated_at;
    }
  }

  return med;
}

/**
 * Issue 1: Single atomic transaction for editing, converting, or disabling an
 * existing Break-Bulk medicine (metadata + Break-Bulk config + optional stock
 * adjustment). Any failure at any stage rolls back ALL changes cleanly.
 */
export async function updateMedicineWithBreakBulk(
  input: UpdateBreakBulkMedicineInput,
  options: UpdateBreakBulkMedicineOptions = {}
): Promise<Medicine> {
  if (!input.medicineId) {
    throw new Error('Medicine ID is required.');
  }
  const cleanName = input.name.trim();
  const cleanGeneric = input.generic_name.trim();
  if (!cleanName) throw new Error('Medicine Name is required.');
  if (!cleanGeneric) throw new Error('Generic Name is required.');

  if (input.breakBulk) {
    const unitsPerPack = Number(input.unitsPerPack ?? 0);
    const tabletsPerStrip = Number(input.tabletsPerStrip ?? 0);
    if (!Number.isInteger(unitsPerPack) || unitsPerPack <= 0) {
      throw new Error('Tablets in 1 Pack must be a positive whole number.');
    }
    if (!Number.isInteger(tabletsPerStrip) || tabletsPerStrip <= 0) {
      throw new Error('Tablets per Strip must be a positive whole number.');
    }
    if (tabletsPerStrip > unitsPerPack || unitsPerPack % tabletsPerStrip !== 0) {
      throw new Error(
        `Tablets in 1 Pack (${unitsPerPack}) must divide evenly by Tablets per Strip (${tabletsPerStrip}).`
      );
    }
    const check = validateBreakBulkInputs({
      packPrice: Number(input.packPrice ?? 0),
      tabletsInPack: unitsPerPack,
      stripsInPack: unitsPerPack / tabletsPerStrip,
      stripPrice: Number(input.stripPrice ?? 0),
      tabletPrice: Number(input.tabletPrice ?? 0),
      packCost:
        input.packCost !== undefined && input.packCost !== null
          ? Number(input.packCost)
          : null,
    });
    if (!check.valid) throw new Error(check.error);
  } else {
    const ordSelling = Number(input.ordinarySellingPrice ?? -1);
    const ordCost = Number(input.ordinaryCostPrice ?? -1);
    if (!Number.isFinite(ordSelling) || ordSelling < 0) {
      throw new Error('Please enter a valid Selling Price.');
    }
    if (!Number.isFinite(ordCost) || ordCost < 0) {
      throw new Error('Please enter a valid Cost Price.');
    }
  }

  if (
    input.targetStockQuantity !== undefined &&
    input.targetStockQuantity !== null &&
    (!Number.isInteger(input.targetStockQuantity) || input.targetStockQuantity < 0)
  ) {
    throw new Error('Target stock quantity must be a whole number of 0 or more.');
  }

  const cleanReason =
    (input.stockAdjustmentReason ?? '').trim() || 'Updated from Edit Medicine';
  const cleanIdemKey = (input.idempotencyKey ?? '').trim() || null;

  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.rpc('update_medicine_with_break_bulk', {
      p_medicine_id: input.medicineId,
      p_name: cleanName,
      p_generic_name: cleanGeneric,
      p_brand: input.brand.trim(),
      p_category: input.category,
      p_strength: input.strength.trim(),
      p_supplier_id: input.supplier_id,
      p_supplier_name: input.supplier_name.trim(),
      p_requires_prescription: Boolean(input.requires_prescription),
      p_break_bulk: input.breakBulk,
      p_units_per_pack: input.breakBulk ? (input.unitsPerPack ?? null) : null,
      p_tablets_per_strip: input.breakBulk ? (input.tabletsPerStrip ?? null) : null,
      p_pack_price: input.breakBulk ? (input.packPrice ?? null) : null,
      p_strip_price: input.breakBulk ? (input.stripPrice ?? null) : null,
      p_tablet_price: input.breakBulk ? (input.tabletPrice ?? null) : null,
      p_pack_cost:
        input.breakBulk && input.packCost !== undefined ? input.packCost : null,
      p_ordinary_selling_price: input.breakBulk
        ? null
        : roundCurrency(Number(input.ordinarySellingPrice ?? 0)),
      p_ordinary_cost_price: input.breakBulk
        ? null
        : roundCurrency(Number(input.ordinaryCostPrice ?? 0)),
      p_target_stock_quantity:
        input.targetStockQuantity !== undefined ? input.targetStockQuantity : null,
      p_stock_adjustment_reason: cleanReason,
      p_idempotency_key: cleanIdemKey,
    });
    if (error) {
      if (isRpcUnavailableOrSchemaCacheError(error, 'update_medicine_with_break_bulk')) {
        throw new Error(
          'Updating or converting Break-Bulk (Strip/Pack) medicines requires the V2.03.03 Supabase database update to be applied first. No changes were saved.'
        );
      }
      throw new Error(error.message);
    }
    if (!data || typeof data !== 'object') {
      throw new Error('Break-Bulk medicine update did not return the saved medicine record.');
    }
    return mapMedicineRow(data);
  }

  // Local mode: deep-clone DB before mutating so ANY failure at ANY stage rolls back 100%
  const originalDb = readLocalDb();
  const working: LocalDatabase = JSON.parse(JSON.stringify(originalDb));
  const med = working.medicines.find((m) => m.id === input.medicineId);
  if (!med) throw new Error('Medicine not found in this pharmacy.');
  const wasBreakBulkBefore = Boolean(med.break_bulk);

  // Stage 1: Break-Bulk config / conversion / disabling
  if (options.simulateFailureAtStage === 'config') {
    throw new Error('Simulated failure during Break-Bulk configuration stage.');
  }
  applyLocalBreakBulkConfigToDb(working, {
    medicineId: input.medicineId,
    breakBulk: input.breakBulk,
    unitsPerPack: input.unitsPerPack,
    tabletsPerStrip: input.tabletsPerStrip,
    packPrice: input.packPrice,
    stripPrice: input.stripPrice,
    tabletPrice: input.tabletPrice,
    packCost: input.packCost,
  });

  // Stage 2: Metadata (and ordinary prices if disabling)
  if (options.simulateFailureAtStage === 'metadata') {
    throw new Error('Simulated failure during metadata update stage.');
  }
  if (input.supplier_id) {
    const matchedSupplier = (working.suppliers ?? []).find(
      (s) => s.id === input.supplier_id
    );
    if (!matchedSupplier) {
      throw new Error('Selected supplier not found in this pharmacy.');
    }
    med.supplier_id = matchedSupplier.id;
    med.supplier_name = matchedSupplier.name || input.supplier_name.trim();
  } else {
    med.supplier_id = null;
    med.supplier_name = input.supplier_name.trim();
  }
  med.name = cleanName;
  med.generic_name = cleanGeneric;
  med.brand = input.brand.trim();
  med.category = input.category;
  med.strength = input.strength.trim();
  med.requires_prescription = Boolean(input.requires_prescription);
  if (!input.breakBulk) {
    med.selling_price = roundCurrency(Number(input.ordinarySellingPrice ?? 0));
    med.cost_price = roundCurrency(Number(input.ordinaryCostPrice ?? 0));
  }
  med.updated_at = new Date().toISOString();

  // Stage 3: Compare targetStockQuantity against post-conversion stock
  // (NOT old pre-conversion stockBefore!) so equal numeric values across a
  // unit-of-measure change (e.g., 30 packs -> 900 tablets -> 30 tablets) are
  // reconciled accurately with proportional cost_remaining adjustment!
  const stockAfterConversion = med.stock_quantity;
  if (options.simulateFailureAtStage === 'stock') {
    throw new Error('Simulated failure during stock adjustment stage.');
  }

  if (
    !wasBreakBulkBefore &&
    input.breakBulk &&
    stockAfterConversion === 0 &&
    (input.targetStockQuantity ?? 0) > 0
  ) {
    throw new Error(
      'Cannot add new Break-Bulk stock directly into historical 0-stock ordinary batches during conversion. Convert at 0 packs first, then use Quick Restock to receive the new Break-Bulk batch.'
    );
  }

  // HIGH-4: Symmetric guard — refuse adding ordinary stock into historical
  // 0-stock Break-Bulk (tablet) batches while disabling Break-Bulk.
  if (
    wasBreakBulkBefore &&
    !input.breakBulk &&
    (input.targetStockQuantity ?? 0) > 0
  ) {
    throw new Error(
      'Cannot add ordinary stock directly into historical 0-stock Break-Bulk batches while disabling Break-Bulk. Disable Break-Bulk at 0 stock first, then use Quick Restock to receive ordinary stock into a fresh batch.'
    );
  }

  if (
    input.targetStockQuantity !== undefined &&
    input.targetStockQuantity !== null &&
    input.targetStockQuantity !== stockAfterConversion
  ) {
    const delta = input.targetStockQuantity - stockAfterConversion;
    const adjNotes =
      !wasBreakBulkBefore && input.breakBulk
        ? `Post-conversion stock reconciliation: changed from ${stockAfterConversion} to ${input.targetStockQuantity} tablets`
        : `Changed from ${stockAfterConversion} to ${input.targetStockQuantity}`;
    working.medicine_batches = working.medicine_batches ?? [];
    working.stock_movements = working.stock_movements ?? [];

    if (cleanIdemKey) {
      const existingMov = working.stock_movements.find(
        (m) => m.idempotency_key === cleanIdemKey
      );
      if (
        existingMov &&
        (existingMov.medicine_id !== med.id || existingMov.quantity_changed !== delta)
      ) {
        throw new Error(
          'Idempotency key was already used for a different medicine or stock operation.'
        );
      }
    }

    const medBatches = working.medicine_batches.filter((b) => b.medicine_id === med.id);
    if (medBatches.length === 0) {
      throw new Error(`No batch record found for ${med.name}. Please reconcile stock first.`);
    }

    if (delta > 0) {
      const targetBatch =
        medBatches
          .slice()
          .sort(
            (a, b) =>
              (b.quantity_remaining > 0 ? 1 : 0) - (a.quantity_remaining > 0 ? 1 : 0) ||
              a.expiry_date.localeCompare(b.expiry_date) ||
              a.id.localeCompare(b.id)
          )[0];
      if (
        targetBatch.cost_remaining !== null &&
        targetBatch.cost_remaining !== undefined
      ) {
        const added = computeLocalBatchOwnedAddedCost(
          med,
          targetBatch,
          delta,
          'manual_adjustment'
        );
        targetBatch.cost_remaining = roundCurrency(targetBatch.cost_remaining + added);
      }
      targetBatch.quantity_remaining += delta;
      targetBatch.updated_at = med.updated_at;
      syncLocalMedicineFromBatches(working, med);
      working.stock_movements.unshift({
        id: randomId('sm'),
        user_id: 'local-pharmacist-1',
        medicine_id: med.id,
        batch_id: targetBatch.id,
        medicine_name: med.name,
        batch_number: targetBatch.batch_number,
        expiry_date: targetBatch.expiry_date,
        movement_type: 'manual_adjustment',
        quantity_before: stockAfterConversion,
        quantity_changed: delta,
        quantity_after: med.stock_quantity,
        reference_id: med.id,
        reference_type: 'adjustment',
        reason: cleanReason,
        notes: adjNotes,
        idempotency_key: cleanIdemKey,
        created_at: med.updated_at,
      });
    } else {
      let remaining = Math.abs(delta);
      const totalAvail = medBatches.reduce((s, b) => s + b.quantity_remaining, 0);
      if (totalAvail < remaining) {
        throw new Error(
          `Not enough stock for ${med.name} (available: ${totalAvail}, attempted change: ${delta})`
        );
      }
      const fefoBatches = medBatches
        .filter((b) => b.quantity_remaining > 0)
        .sort(
          (a, b) =>
            a.expiry_date.localeCompare(b.expiry_date) ||
            a.created_at.localeCompare(b.created_at) ||
            a.id.localeCompare(b.id)
        );
      let partIdx = 0;
      for (const batch of fefoBatches) {
        if (remaining <= 0) break;
        const batchQtyBefore = batch.quantity_remaining;
        const take = Math.min(remaining, batchQtyBefore);
        partIdx += 1;
        const beforeSlice = med.stock_quantity;

        if (batch.cost_remaining !== null && batch.cost_remaining !== undefined) {
          const sliceCost =
            take === batchQtyBefore
              ? roundCurrency(batch.cost_remaining)
              : Math.min(
                  roundCurrency(batch.cost_remaining),
                  roundCurrency((batch.cost_remaining * take) / batchQtyBefore)
                );
          batch.cost_remaining = Math.max(0, roundCurrency(batch.cost_remaining - sliceCost));
        }

        batch.quantity_remaining -= take;
        batch.updated_at = med.updated_at;
        syncLocalMedicineFromBatches(working, med);
        working.stock_movements.unshift({
          id: randomId('sm'),
          user_id: 'local-pharmacist-1',
          medicine_id: med.id,
          batch_id: batch.id,
          medicine_name: med.name,
          batch_number: batch.batch_number,
          expiry_date: batch.expiry_date,
          movement_type: 'manual_adjustment',
          quantity_before: beforeSlice,
          quantity_changed: -take,
          quantity_after: med.stock_quantity,
          reference_id: med.id,
          reference_type: 'adjustment',
          reason: cleanReason,
          notes: adjNotes,
          idempotency_key: cleanIdemKey
            ? partIdx === 1
              ? cleanIdemKey
              : `${cleanIdemKey}:part:${partIdx}`
            : null,
          created_at: med.updated_at,
        });
        remaining -= take;
      }
    }
  }

  // Commit atomically ONLY after all 3 stages succeed
  writeLocalDb(working);
  return med;
}

export interface ConfigureBreakBulkInput {
  medicineId: string;
  breakBulk: boolean;
  unitsPerPack?: number | null;
  tabletsPerStrip?: number | null;
  packPrice?: number | null;
  stripPrice?: number | null;
  tabletPrice?: number | null;
  packCost?: number | null;
}

export async function configureMedicineBreakBulk(
  input: ConfigureBreakBulkInput
): Promise<Medicine> {
  if (!input.medicineId) {
    throw new Error('Medicine ID is required.');
  }

  if (input.breakBulk) {
    const unitsPerPack = Number(input.unitsPerPack ?? 0);
    const tabletsPerStrip = Number(input.tabletsPerStrip ?? 0);
    if (!Number.isInteger(unitsPerPack) || unitsPerPack <= 0) {
      throw new Error('Tablets in 1 Pack must be a positive whole number.');
    }
    if (!Number.isInteger(tabletsPerStrip) || tabletsPerStrip <= 0) {
      throw new Error('Tablets per Strip must be a positive whole number.');
    }
    if (tabletsPerStrip > unitsPerPack || unitsPerPack % tabletsPerStrip !== 0) {
      throw new Error(
        `Tablets in 1 Pack (${unitsPerPack}) must divide evenly by Tablets per Strip (${tabletsPerStrip}).`
      );
    }
    const validationInput: BreakBulkValidationInput = {
      packPrice: Number(input.packPrice ?? 0),
      tabletsInPack: unitsPerPack,
      stripsInPack: unitsPerPack / tabletsPerStrip,
      stripPrice: Number(input.stripPrice ?? 0),
      tabletPrice: Number(input.tabletPrice ?? 0),
      packCost:
        input.packCost !== undefined && input.packCost !== null
          ? Number(input.packCost)
          : null,
    };
    const check = validateBreakBulkInputs(validationInput);
    if (!check.valid) {
      throw new Error(check.error);
    }
  }

  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.rpc('configure_medicine_break_bulk', {
      p_medicine_id: input.medicineId,
      p_break_bulk: input.breakBulk,
      p_units_per_pack: input.breakBulk ? (input.unitsPerPack ?? null) : null,
      p_tablets_per_strip: input.breakBulk ? (input.tabletsPerStrip ?? null) : null,
      p_pack_price: input.breakBulk ? (input.packPrice ?? null) : null,
      p_strip_price: input.breakBulk ? (input.stripPrice ?? null) : null,
      p_tablet_price: input.breakBulk ? (input.tabletPrice ?? null) : null,
      p_pack_cost:
        input.breakBulk && input.packCost !== undefined ? input.packCost : null,
    });
    if (error) {
      if (isRpcUnavailableOrSchemaCacheError(error, 'configure_medicine_break_bulk')) {
        throw new Error(
          'Saving Break-Bulk (Strip/Pack) settings requires the V2.03.03 Supabase database update to be applied first. No Break-Bulk settings were changed in Supabase.'
        );
      }
      throw new Error(error.message);
    }
    if (!data || typeof data !== 'object') {
      throw new Error('Break-Bulk configuration did not return the updated medicine record.');
    }
    return mapMedicineRow(data);
  }

  const db = readLocalDb();
  const updated = applyLocalBreakBulkConfigToDb(db, input);
  writeLocalDb(db);
  return updated;
}

export interface MedicineDeleteEligibility {
  allowed: boolean;
  status: BatchFoundationStatus;
  reason: string;
}

export async function detectBatchFoundation(): Promise<BatchFoundationStatus> {
  if (!isSupabaseConfigured || !supabase) return 'detected';
  try {
    const { error } = await supabase.from('medicine_batches').select('id').limit(1);
    if (!error) return 'detected';
    return classifyBatchFoundationError(error);
  } catch {
    return 'unknown';
  }
}

export async function checkMedicineDeleteEligibility(
  id: string
): Promise<MedicineDeleteEligibility> {
  if (isSupabaseConfigured && supabase) {
    const status = await detectBatchFoundation();
    if (status !== 'detected') {
      return {
        allowed: false,
        status,
        reason: getPermanentDeleteBlockedMessage(status, 0),
      };
    }

    let medRes: { data: { stock_quantity?: number | string } | null; error: { message?: string } | null };
    try {
      medRes = await supabase
        .from('medicines')
        .select('stock_quantity')
        .eq('id', id)
        .maybeSingle();
    } catch (err) {
      return {
        allowed: false,
        status: 'detected',
        reason: `Could not verify medicine history before deletion (${err instanceof Error ? err.message : 'network error'}). No records were changed.`,
      };
    }

    if (medRes.error) {
      return {
        allowed: false,
        status: 'detected',
        reason: `Could not verify medicine history before deletion (${medRes.error.message || 'query error'}). No records were changed.`,
      };
    }
    if (!medRes.data) {
      return {
        allowed: false,
        status: 'detected',
        reason: 'Medicine not found.',
      };
    }

    const stockQty = Number(medRes.data.stock_quantity ?? 0);
    if (stockQty > 0) {
      return {
        allowed: false,
        status: 'detected',
        reason: getPermanentDeleteBlockedMessage('detected', stockQty),
      };
    }

    let saleRes: { data: unknown[] | null; error: { message?: string } | null };
    let moveRes: { data: unknown[] | null; error: { message?: string } | null };
    let batchRes: { data: unknown[] | null; error: { message?: string } | null };
    try {
      [saleRes, moveRes, batchRes] = await Promise.all([
        supabase.from('sale_items').select('id').eq('medicine_id', id).limit(1),
        supabase.from('stock_movements').select('id').eq('medicine_id', id).limit(1),
        supabase
          .from('medicine_batches')
          .select('id')
          .eq('medicine_id', id)
          .or('is_opening_balance.eq.false,quantity_received.gt.0,quantity_remaining.gt.0')
          .limit(1),
      ]);
    } catch (err) {
      return {
        allowed: false,
        status: 'detected',
        reason: `Could not verify medicine history before deletion (${err instanceof Error ? err.message : 'network error'}). No records were changed.`,
      };
    }

    const checkErr = saleRes.error || moveRes.error || batchRes.error;
    if (checkErr) {
      return {
        allowed: false,
        status: 'detected',
        reason: `Could not verify medicine history before deletion (${checkErr.message || 'query error'}). No records were changed.`,
      };
    }

    if (
      (saleRes.data ?? []).length > 0 ||
      (moveRes.data ?? []).length > 0 ||
      (batchRes.data ?? []).length > 0
    ) {
      return {
        allowed: false,
        status: 'detected',
        reason:
          'This medicine has stock or transaction history and cannot be permanently deleted. Archive it instead to hide it from POS while keeping all records intact.',
      };
    }

    return { allowed: true, status: 'detected', reason: '' };
  }

  const db = readLocalDb();
  const med = db.medicines.find((m) => m.id === id);
  if (!med) {
    return { allowed: false, status: 'detected', reason: 'Medicine not found.' };
  }
  const hasSales = db.sales.some((s) => s.items.some((i) => i.medicine_id === id));
  const hasMovements = (db.stock_movements ?? []).some((m) => m.medicine_id === id);
  const hasBatchHistory = (db.medicine_batches ?? []).some(
    (b) =>
      b.medicine_id === id &&
      (!b.is_opening_balance || b.quantity_received > 0 || b.quantity_remaining > 0)
  );
  if (med.stock_quantity > 0) {
    return {
      allowed: false,
      status: 'detected',
      reason: getPermanentDeleteBlockedMessage('detected', med.stock_quantity),
    };
  }
  if (hasSales || hasMovements || hasBatchHistory) {
    return {
      allowed: false,
      status: 'detected',
      reason:
        'This medicine has stock or transaction history and cannot be permanently deleted. Archive it instead to hide it from POS while keeping all records intact.',
    };
  }
  return { allowed: true, status: 'detected', reason: '' };
}

export async function deleteMedicine(id: string): Promise<void> {
  const eligibility = await checkMedicineDeleteEligibility(id);
  if (!eligibility.allowed) {
    throw new Error(eligibility.reason);
  }

  if (isSupabaseConfigured && supabase) {
    // Authoritative history protection is enforced server-side by
    // private.prevent_medicine_delete_with_history() after V2.03.01.
    const { error } = await supabase.from('medicines').delete().eq('id', id);
    if (error) throw new Error(error.message);
    return;
  }

  const db = readLocalDb();
  db.medicines = db.medicines.filter((m) => m.id !== id);
  db.medicine_batches = (db.medicine_batches ?? []).filter((b) => b.medicine_id !== id);
  writeLocalDb(db);
}

function isRpcUnavailableOrSchemaCacheError(
  error: { code?: string; message?: string },
  rpcName: string
): boolean {
  const code = (error.code ?? '').toUpperCase();
  const msg = (error.message ?? '').toLowerCase();
  if (code === 'PGRST002' || code === 'PGRST202') return true;
  const escaped = rpcName.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mentionsExactRpc = new RegExp(`(?:^|[^a-z0-9_])${escaped}(?:$|[^a-z0-9_])`).test(
    msg
  );
  if (!mentionsExactRpc) return false;
  if (code === '42883') return true;
  return (
    msg.includes('schema cache') ||
    msg.includes('could not find the function') ||
    (msg.includes('function') && msg.includes('does not exist'))
  );
}

function isMissingDbObjectError(
  error: { code?: string; message?: string },
  objectName: string
): boolean {
  const code = (error.code ?? '').toUpperCase();
  if (code === 'PGRST202' || code === 'PGRST205' || code === '42883' || code === '42P01') {
    return true;
  }
  const msg = (error.message ?? '').toLowerCase();
  return (
    msg.includes(objectName.toLowerCase()) &&
    (msg.includes('does not exist') ||
      msg.includes('could not find') ||
      msg.includes('schema cache'))
  );
}

export async function archiveMedicine(id: string, reason = ''): Promise<void> {
  const cleanReason = reason.trim() || 'Archived by pharmacist';
  if (isSupabaseConfigured && supabase) {
    const { error } = await supabase.rpc('archive_medicine', {
      p_medicine_id: id,
      p_reason: cleanReason,
    });
    if (error) {
      if (isMissingDbObjectError(error, 'archive_medicine')) {
        throw new Error(
          'Archiving requires the V2.03.01 database update to be applied first. No records were changed.'
        );
      }
      throw new Error(error.message);
    }
    return;
  }

  const db = readLocalDb();
  const med = db.medicines.find((m) => m.id === id);
  if (!med) throw new Error('Medicine not found');
  med.is_archived = true;
  med.archived_at = med.archived_at ?? new Date().toISOString();
  med.archived_reason = cleanReason;
  writeLocalDb(db);
}

export async function restoreMedicine(id: string): Promise<void> {
  if (isSupabaseConfigured && supabase) {
    const { error } = await supabase.rpc('restore_medicine', {
      p_medicine_id: id,
    });
    if (error) {
      if (isMissingDbObjectError(error, 'restore_medicine')) {
        throw new Error(
          'Restoring requires the V2.03.01 database update to be applied first. No records were changed.'
        );
      }
      throw new Error(error.message);
    }
    return;
  }

  const db = readLocalDb();
  const med = db.medicines.find((m) => m.id === id);
  if (!med) throw new Error('Medicine not found');
  med.is_archived = false;
  med.archived_at = null;
  med.archived_reason = '';
  writeLocalDb(db);
}

// ---------------------------------------------------------------------------
// SUPPLIERS
// ---------------------------------------------------------------------------

export interface SupplierInput {
  name: string;
  phone: string;
  location: string;
}

export async function addSupplier(input: SupplierInput): Promise<Supplier> {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('suppliers')
      .insert({
        name: input.name.trim(),
        phone: input.phone.trim(),
        location: input.location.trim(),
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return data;
  }

  const db = readLocalDb();
  const created: Supplier = {
    id: randomId('sup'),
    name: input.name.trim(),
    phone: input.phone.trim(),
    location: input.location.trim(),
    created_at: new Date().toISOString(),
  };
  db.suppliers.push(created);
  writeLocalDb(db);
  return created;
}

export async function updateSupplier(id: string, input: SupplierInput): Promise<Supplier> {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('suppliers')
      .update({
        name: input.name.trim(),
        phone: input.phone.trim(),
        location: input.location.trim(),
      })
      .eq('id', id)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return data;
  }

  const db = readLocalDb();
  const idx = db.suppliers.findIndex((s) => s.id === id);
  if (idx === -1) throw new Error('Supplier not found');
  const updated: Supplier = {
    ...db.suppliers[idx],
    name: input.name.trim(),
    phone: input.phone.trim(),
    location: input.location.trim(),
  };
  db.suppliers[idx] = updated;
  writeLocalDb(db);
  return updated;
}

export async function deleteSupplier(id: string): Promise<void> {
  if (isSupabaseConfigured && supabase) {
    const { error } = await supabase.from('suppliers').delete().eq('id', id);
    if (error) throw new Error(error.message);
    return;
  }

  const db = readLocalDb();
  db.suppliers = db.suppliers.filter((s) => s.id !== id);
  writeLocalDb(db);
}

// ---------------------------------------------------------------------------
// PATIENTS
// ---------------------------------------------------------------------------

export interface PatientInput {
  name: string;
  phone: string;
}

export async function addPatient(input: PatientInput): Promise<Patient> {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('patients')
      .insert({
        name: input.name.trim(),
        phone: input.phone.trim(),
        amount_owed: 0,
      })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return {
      ...data,
      amount_owed: Number(data.amount_owed ?? 0),
    };
  }

  const db = readLocalDb();
  const created: Patient = {
    id: randomId('pat'),
    name: input.name.trim(),
    phone: input.phone.trim(),
    amount_owed: 0,
    created_at: new Date().toISOString(),
  };
  db.patients.push(created);
  writeLocalDb(db);
  return created;
}

export async function updatePatient(id: string, input: PatientInput): Promise<Patient> {
  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase
      .from('patients')
      .update({
        name: input.name.trim(),
        phone: input.phone.trim(),
      })
      .eq('id', id)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return {
      ...data,
      amount_owed: Number(data.amount_owed ?? 0),
    };
  }

  const db = readLocalDb();
  const idx = db.patients.findIndex((p) => p.id === id);
  if (idx === -1) throw new Error('Patient not found');
  const updated: Patient = {
    ...db.patients[idx],
    name: input.name.trim(),
    phone: input.phone.trim(),
  };
  db.patients[idx] = updated;
  writeLocalDb(db);
  return updated;
}

export async function recordPatientPayment(
  patientId: string,
  amount: number,
  idempotencyKey?: string
): Promise<number> {
  const parsedAmount = parsePaymentAmount(amount);
  if (parsedAmount === null || parsedAmount <= 0) {
    throw new Error('Please enter a valid payment amount greater than 0 (up to 2 decimal places).');
  }
  const cleanKey = idempotencyKey?.trim() || null;

  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.rpc('record_credit_payment', {
      p_patient_id: patientId,
      p_amount: parsedAmount,
      p_idempotency_key: cleanKey,
    });
    if (error) throw new Error(error.message);
    return Number(data ?? 0);
  }

  const db = readLocalDb();
  const patient = db.patients.find((p) => p.id === patientId);
  if (!patient) throw new Error('Patient not found');

  db.credit_payments = db.credit_payments ?? [];
  if (cleanKey) {
    const existing = db.credit_payments.find((cp) => cp.idempotency_key === cleanKey);
    if (existing) {
      if (existing.patient_id !== patientId || existing.amount !== parsedAmount) {
        throw new Error(
          'Idempotency key conflict: this payment key was already used for a different repayment.'
        );
      }
      return patient.amount_owed;
    }
  }

  if (patient.amount_owed <= 0) {
    throw new Error('This customer has no outstanding credit balance.');
  }
  if (parsedAmount > roundCurrency(patient.amount_owed)) {
    throw new Error(
      `Payment amount (GH¢ ${parsedAmount.toFixed(2)}) exceeds customer outstanding balance (GH¢ ${roundCurrency(patient.amount_owed).toFixed(2)}).`
    );
  }

  let remaining = parsedAmount;

  const unpaidSales = db.sales
    .filter(
      (s) =>
        s.patient_id === patientId &&
        s.is_credit &&
        s.status !== 'voided' &&
        s.credit_paid < s.total_amount
    )
    .sort((a, b) => a.created_at.localeCompare(b.created_at));

  for (const sale of unpaidSales) {
    if (remaining <= 0) break;
    const due = roundCurrency(sale.total_amount - sale.credit_paid);
    const payHere = Math.min(remaining, due);
    sale.credit_paid = roundCurrency(sale.credit_paid + payHere);
    remaining = roundCurrency(remaining - payHere);
  }

  patient.amount_owed = Math.max(0, roundCurrency(patient.amount_owed - parsedAmount));
  db.credit_payments.unshift({
    id: randomId('cp'),
    user_id: 'local-pharmacist-1',
    patient_id: patientId,
    sale_id: null,
    amount: parsedAmount,
    payment_type: 'credit_repayment',
    notes: 'Credit repayment recorded',
    idempotency_key: cleanKey,
    created_at: new Date().toISOString(),
  });
  writeLocalDb(db);
  return patient.amount_owed;
}

// ---------------------------------------------------------------------------
// CHECKOUT / COMPLETE SALE
// ---------------------------------------------------------------------------

export interface CheckoutPayload {
  cart: CartItem[];
  patientId: string | null;
  patientName: string;
  doctorName: string;
  paymentMethod: PaymentMethod;
  amountPaid: number;
  idempotencyKey?: string;
}

const MAX_RECEIPT_RETRY_ATTEMPTS = 3;

function isReceiptNumberConflictError(error: {
  code?: string;
  message?: string;
  details?: string;
}): boolean {
  if (error.code !== '23505') return false;
  const combined = `${error.message ?? ''} ${error.details ?? ''}`.toLowerCase();
  return combined.includes('uq_sales_user_receipt_number');
}

export interface CompleteSaleOptions {
  /**
   * Internal/test override for exercising the V2.03.03 Supabase Strip/Pack RPC
   * payload before SUPABASE_BREAK_BULK_CHECKOUT_ENABLED is flipped for cutover.
   */
  allowSupabaseBreakBulk?: boolean;
}

export async function completeSale(
  payload: CheckoutPayload,
  options: CompleteSaleOptions = {}
): Promise<Sale> {
  if (payload.cart.length === 0) {
    throw new Error('Your cart is empty.');
  }

  // Client-side guard (also strictly enforced server-side in Postgres RPC)
  const tabletsRequestedByMed = new Map<string, number>();
  let clientExpectedTotal = 0;
  for (const item of payload.cart) {
    if (getExpiryStatus(item.medicine.expiry_date) === 'expired') {
      throw new Error(`Expired! Cannot sell ${item.medicine.name}`);
    }
    if (item.quantity <= 0) {
      throw new Error('Invalid quantity in cart.');
    }
    const tabletsUsed = item.quantity * (item.tablets_per_unit ?? 1);
    const totalUsed = (tabletsRequestedByMed.get(item.medicine.id) ?? 0) + tabletsUsed;
    tabletsRequestedByMed.set(item.medicine.id, totalUsed);
    if (totalUsed > item.medicine.stock_quantity) {
      throw new Error(
        `Only ${item.medicine.stock_quantity} left in stock for ${item.medicine.name}.`
      );
    }
    const unitPrice = item.unit_price ?? item.medicine.selling_price;
    clientExpectedTotal = roundCurrency(
      clientExpectedTotal + roundCurrency(unitPrice * item.quantity)
    );
  }

  const hasRx = payload.cart.some((item) => item.medicine.requires_prescription);
  if (hasRx && (!payload.patientName.trim() || !payload.doctorName.trim())) {
    throw new Error('Prescription medicine requires Patient Name and Doctor Name.');
  }

  const paymentCheck = validateCheckoutPayment({
    totalPayable: clientExpectedTotal,
    paymentMethod: payload.paymentMethod,
    amountPaid: payload.amountPaid,
    hasCustomer: Boolean(payload.patientId),
  });
  if (!paymentCheck.valid || paymentCheck.normalizedAmountPaid === null) {
    throw new Error(paymentCheck.errorMessage);
  }

  const normalizedAmountPaid = paymentCheck.normalizedAmountPaid;
  const cleanIdemKey = payload.idempotencyKey?.trim() || null;
  let receiptNumber = generateReceiptNumber();

  if (isSupabaseConfigured && supabase) {
    const hasStripOrPack = payload.cart.some(
      (item) => item.sell_unit === 'strip' || item.sell_unit === 'pack'
    );
    const allowSupabaseBreakBulk =
      options.allowSupabaseBreakBulk ?? SUPABASE_BREAK_BULK_CHECKOUT_ENABLED;

    if (hasStripOrPack && !allowSupabaseBreakBulk) {
      throw new Error(STRIP_PACK_MIGRATION_GUARD_MESSAGE);
    }

    const rpcItems = payload.cart.map((item) => {
      const unitType: SaleUnitType = item.sell_unit ?? 'item';
      if (unitType !== 'item' && !item.medicine.break_bulk) {
        throw new Error(
          `${item.medicine.name} is not configured for ${unitType} selling in Supabase yet. Open Medicines -> Edit and save its Break-Bulk setup first.`
        );
      }
      return {
        medicine_id: item.medicine.id,
        quantity: item.quantity,
        dosage_instruction: item.dosage_instruction.trim(),
        ...(unitType !== 'item' ? { unit_type: unitType } : {}),
      };
    });
    const resolvedPatientName = payload.patientName.trim() || 'Walk-in Customer';
    const resolvedDoctorName = payload.doctorName.trim();

    let saleId: string | null = null;
    for (let attempt = 1; attempt <= MAX_RECEIPT_RETRY_ATTEMPTS; attempt++) {
      const { data, error: rpcError } = await supabase.rpc('complete_sale', {
        p_receipt_number: receiptNumber,
        p_patient_id: payload.patientId,
        p_patient_name: resolvedPatientName,
        p_doctor_name: resolvedDoctorName,
        p_payment_method: payload.paymentMethod,
        p_items: rpcItems,
        p_amount_paid: normalizedAmountPaid,
        p_idempotency_key: cleanIdemKey,
      });

      if (!rpcError) {
        saleId = data;
        break;
      }

      if (
        isReceiptNumberConflictError(rpcError) &&
        attempt < MAX_RECEIPT_RETRY_ATTEMPTS
      ) {
        let nextNumber = generateReceiptNumber();
        while (nextNumber === receiptNumber) {
          nextNumber = generateReceiptNumber();
        }
        receiptNumber = nextNumber;
        continue;
      }

      if (isReceiptNumberConflictError(rpcError)) {
        throw new Error(
          'Could not generate a unique receipt number. Please tap Complete Sale again.'
        );
      }

      throw new Error(rpcError.message);
    }

    if (!saleId) {
      throw new Error('Checkout did not return a sale ID. Please try again.');
    }

    const [saleRes, itemsRes] = await Promise.all([
      supabase.from('sales').select('*').eq('id', saleId).single(),
      supabase.from('sale_items').select('*').eq('sale_id', saleId),
    ]);

    if (saleRes.error) throw new Error(saleRes.error.message);
    if (itemsRes.error) throw new Error(itemsRes.error.message);

    const s = saleRes.data;
    return {
      id: s.id,
      receipt_number: s.receipt_number,
      patient_id: s.patient_id,
      patient_name: s.patient_name ?? 'Walk-in Customer',
      doctor_name: s.doctor_name ?? '',
      payment_method: s.payment_method as PaymentMethod,
      is_credit: Boolean(s.is_credit),
      credit_paid: Number(s.credit_paid ?? 0),
      total_amount: Number(s.total_amount ?? 0),
      total_profit: Number(s.total_profit ?? 0),
      items_count: Number(s.items_count ?? 0),
      status: s.status === 'voided' ? 'voided' : 'completed',
      void_reason: s.void_reason ?? '',
      voided_at: s.voided_at ?? null,
      idempotency_key: s.idempotency_key ?? null,
      created_at: s.created_at,
      items: (itemsRes.data ?? []).map((row) => mapSaleItemRow(row)),
    };
  }

  const db = readLocalDb();
  const isCredit = payload.paymentMethod === 'Credit';

  if (cleanIdemKey) {
    const existingSale = db.sales.find((s) => s.idempotency_key === cleanIdemKey);
    if (existingSale) {
      const existingInitialPaid = isCredit
        ? (db.credit_payments ?? []).find(
            (cp) =>
              cp.sale_id === existingSale.id &&
              cp.payment_type === 'initial_credit_payment'
          )?.amount ?? 0
        : existingSale.total_amount;
      if (
        existingSale.payment_method !== payload.paymentMethod ||
        existingSale.patient_id !== payload.patientId ||
        existingInitialPaid !== normalizedAmountPaid
      ) {
        throw new Error(
          'Idempotency key conflict: this checkout key was already used for a different sale.'
        );
      }
      return existingSale;
    }
  }

  // Validate against authoritative local DB records BEFORE mutating stock or credit
  db.medicine_batches = db.medicine_batches ?? [];
  const todayStr = new Date().toISOString().slice(0, 10);
  const ensureLocalBatches = (med: Medicine): MedicineBatch[] => {
    let medBatches = db.medicine_batches!.filter((b) => b.medicine_id === med.id);
    if (medBatches.length === 0) {
      const opening: MedicineBatch = {
        id: randomId('bat'),
        user_id: 'local-pharmacist-1',
        medicine_id: med.id,
        batch_number: med.batch_number || 'OPENING-BATCH',
        expiry_date: med.expiry_date,
        quantity_received: med.stock_quantity,
        quantity_remaining: med.stock_quantity,
        unit_cost: med.cost_price,
        selling_price: med.selling_price,
        supplier_id: med.supplier_id,
        supplier_name: med.supplier_name,
        is_opening_balance: true,
        idempotency_key: `opening_batch:${med.id}`,
        created_at: med.created_at,
        updated_at: med.created_at,
      };
      db.medicine_batches!.push(opening);
      medBatches = [opening];
    }
    return medBatches;
  };

  interface ResolvedLocalLine {
    cartItem: CartItem;
    med: Medicine;
    unitType: SaleUnitType;
    tabletsPerUnit: number;
    unitPrice: number;
    requiredTablets: number;
    lineExpectedTotal: number;
  }

  const resolvedLines: ResolvedLocalLine[] = [];
  const localRequestedByMed = new Map<string, number>();
  let authoritativeTotal = 0;

  for (const cartItem of payload.cart) {
    const med = db.medicines.find((m) => m.id === cartItem.medicine.id);
    if (!med) throw new Error(`Medicine not found: ${cartItem.medicine.name}`);
    if (med.is_archived) {
      throw new Error(`${med.name} is archived and cannot be sold.`);
    }

    const unitType: SaleUnitType = cartItem.sell_unit ?? 'item';
    let tabletsPerUnit = 1;
    let unitPrice = med.selling_price;

    if (unitType !== 'item') {
      if (!med.break_bulk) {
        throw new Error(
          `${med.name} is not configured for ${unitType} selling. Save its Break-Bulk setup in Medicines first.`
        );
      }
      const upp = Number(med.units_per_pack ?? 0);
      const tps = Number(med.tablets_per_strip ?? 0);
      if (
        !Number.isInteger(upp) ||
        upp <= 0 ||
        !Number.isInteger(tps) ||
        tps <= 0 ||
        tps > upp ||
        upp % tps !== 0
      ) {
        throw new Error(`${med.name} has an invalid Break-Bulk conversion ratio.`);
      }
      if (unitType === 'tablet') {
        tabletsPerUnit = 1;
        unitPrice = Number(med.tablet_price ?? med.selling_price);
      } else if (unitType === 'strip') {
        tabletsPerUnit = tps;
        unitPrice = Number(med.strip_price ?? 0);
      } else {
        tabletsPerUnit = upp;
        unitPrice = Number(med.pack_price ?? 0);
      }
      if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
        throw new Error(`${med.name} has no valid ${unitType} selling price configured.`);
      }
    }

    const requiredTablets = cartItem.quantity * tabletsPerUnit;
    const lineExpectedTotal = roundCurrency(unitPrice * cartItem.quantity);
    resolvedLines.push({
      cartItem,
      med,
      unitType,
      tabletsPerUnit,
      unitPrice,
      requiredTablets,
      lineExpectedTotal,
    });

    localRequestedByMed.set(
      med.id,
      (localRequestedByMed.get(med.id) ?? 0) + requiredTablets
    );
    authoritativeTotal = roundCurrency(authoritativeTotal + lineExpectedTotal);
  }

  for (const [medId, requiredTotal] of localRequestedByMed.entries()) {
    const med = db.medicines.find((m) => m.id === medId)!;
    const batches = ensureLocalBatches(med);
    const totalBatchStock = batches.reduce((s, b) => s + b.quantity_remaining, 0);
    const sellableStock = batches
      .filter((b) => b.expiry_date >= todayStr && b.quantity_remaining > 0)
      .reduce((s, b) => s + b.quantity_remaining, 0);

    if (sellableStock === 0) {
      if (totalBatchStock > 0 || getExpiryStatus(med.expiry_date) === 'expired') {
        throw new Error(`Expired! Cannot sell ${med.name}`);
      }
      throw new Error(`Not enough stock for ${med.name} (available: 0, requested: ${requiredTotal})`);
    }
    if (sellableStock < requiredTotal) {
      throw new Error(
        med.break_bulk
          ? `Not enough non-expired tablets for ${med.name} (available: ${sellableStock} tablets, requested: ${requiredTotal} tablets)`
          : `Not enough non-expired stock for ${med.name} (available: ${sellableStock}, requested: ${requiredTotal})`
      );
    }
  }

  const localPaymentCheck = validateCheckoutPayment({
    totalPayable: authoritativeTotal,
    paymentMethod: payload.paymentMethod,
    amountPaid: normalizedAmountPaid,
    hasCustomer: Boolean(payload.patientId),
  });
  if (!localPaymentCheck.valid || localPaymentCheck.normalizedAmountPaid === null) {
    throw new Error(localPaymentCheck.errorMessage);
  }

  let matchedPatient: Patient | undefined;
  if (payload.patientId) {
    matchedPatient = db.patients.find((p) => p.id === payload.patientId);
    if (!matchedPatient) throw new Error('Selected customer not found.');
  } else if (isCredit) {
    throw new Error('Please select or add a customer for a credit sale.');
  }

  while (db.sales.some((s) => s.receipt_number === receiptNumber)) {
    receiptNumber = generateReceiptNumber();
  }
  const saleId = randomId('sale');
  let totalAmount = 0;
  let totalProfit = 0;
  let itemsCount = 0;
  const saleItems: SaleItem[] = [];

  for (const line of resolvedLines) {
    const { cartItem, med, unitType, tabletsPerUnit, unitPrice, requiredTablets, lineExpectedTotal } =
      line;
    const sellableBatches = ensureLocalBatches(med)
      .filter((b) => b.expiry_date >= todayStr && b.quantity_remaining > 0)
      .sort(
        (a, b) =>
          a.expiry_date.localeCompare(b.expiry_date) ||
          a.created_at.localeCompare(b.created_at) ||
          a.id.localeCompare(b.id)
      );

    let remainingTablets = requiredTablets;
    let cumTablets = 0;
    let allocatedLineTotal = 0;

    // M1: Count customer cart quantity ONCE per cart line (not per internal batch slice)
    itemsCount += cartItem.quantity;

    for (const batch of sellableBatches) {
      if (remainingTablets <= 0) break;
      const takeTablets = Math.min(remainingTablets, batch.quantity_remaining);

      const qtyBefore = med.stock_quantity;
      const batchQtyBefore = batch.quantity_remaining;

      // Exact perpetual acquisition cost allocation (zero rounding drift for
      // non-even divisions like GH¢ 10.00 / 30 or GH¢ 20.00 / 60).
      let sliceCostTotal: number;
      if (batch.cost_remaining !== null && batch.cost_remaining !== undefined) {
        if (takeTablets === batchQtyBefore) {
          sliceCostTotal = roundCurrency(batch.cost_remaining);
        } else {
          sliceCostTotal = Math.min(
            roundCurrency(batch.cost_remaining),
            roundCurrency((batch.cost_remaining * takeTablets) / batchQtyBefore)
          );
        }
        batch.cost_remaining = Math.max(
          0,
          roundCurrency(batch.cost_remaining - sliceCostTotal)
        );
      } else {
        sliceCostTotal = roundCurrency(batch.unit_cost * takeTablets);
      }

      batch.quantity_remaining -= takeTablets;
      batch.updated_at = new Date().toISOString();
      const qtyAfter = syncLocalMedicineFromBatches(db, med);

      // M1: Cumulative-target rounding guarantees sliceTotal >= 0 & exact sum = lineExpectedTotal
      cumTablets += takeTablets;
      const cumTarget = roundCurrency(
        (lineExpectedTotal * cumTablets) / requiredTablets
      );
      const sliceTotal = roundCurrency(cumTarget - allocatedLineTotal);
      allocatedLineTotal = cumTarget;

      let sliceQty: number;
      let sliceUnitType: SaleUnitType;
      let sliceUnitPrice: number;
      let sliceUnitCost: number;
      if (takeTablets % tabletsPerUnit === 0) {
        sliceQty = takeTablets / tabletsPerUnit;
        sliceUnitType = unitType;
        sliceUnitPrice = unitPrice;
        sliceUnitCost = roundCurrency(sliceCostTotal / sliceQty);
      } else {
        sliceQty = takeTablets;
        sliceUnitType = 'tablet';
        sliceUnitPrice = roundCurrency(sliceTotal / takeTablets);
        sliceUnitCost = roundCurrency(sliceCostTotal / takeTablets);
      }

      const sliceProfit = roundCurrency(sliceTotal - sliceCostTotal);
      totalAmount = roundCurrency(totalAmount + sliceTotal);
      totalProfit = roundCurrency(totalProfit + sliceProfit);

      const saleItemId = randomId('si');
      const movementReason =
        unitType === 'strip' || unitType === 'pack'
          ? `Sale ${receiptNumber} (${unitType}: ${takeTablets} tablets)`
          : unitType === 'tablet'
            ? `Sale ${receiptNumber} (${takeTablets} ${takeTablets === 1 ? 'tablet' : 'tablets'})`
            : `Sale ${receiptNumber}`;

      db.stock_movements = db.stock_movements ?? [];
      db.stock_movements.unshift({
        id: randomId('sm'),
        user_id: 'local-pharmacist-1',
        medicine_id: med.id,
        batch_id: batch.id,
        medicine_name: med.name,
        batch_number: batch.batch_number,
        expiry_date: batch.expiry_date,
        movement_type: 'sale',
        quantity_before: qtyBefore,
        quantity_changed: -takeTablets,
        quantity_after: qtyAfter,
        reference_id: saleId,
        reference_type: 'sale',
        reason: movementReason,
        notes: cartItem.dosage_instruction.trim(),
        idempotency_key: `sale_item:${saleItemId}`,
        created_at: new Date().toISOString(),
      });

      saleItems.push({
        id: saleItemId,
        sale_id: saleId,
        medicine_id: med.id,
        batch_id: batch.id,
        medicine_name: med.name,
        generic_name: med.generic_name,
        strength: med.strength,
        batch_number: batch.batch_number,
        expiry_date: batch.expiry_date,
        dosage_instruction: cartItem.dosage_instruction.trim(),
        quantity: sliceQty,
        unit_price: sliceUnitPrice,
        unit_cost: sliceUnitCost,
        cost_total: sliceCostTotal,
        line_total: sliceTotal,
        requires_prescription: med.requires_prescription,
        unit_type: sliceUnitType,
        units_deducted: takeTablets,
      });

      remainingTablets -= takeTablets;
    }

    if (remainingTablets > 0) {
      throw new Error(`Could not allocate full quantity for ${med.name} across non-expired batches.`);
    }
  }

  let patientName = payload.patientName.trim() || 'Walk-in Customer';
  const creditPaid = isCredit ? localPaymentCheck.normalizedAmountPaid : totalAmount;
  const outstandingBalance = isCredit ? localPaymentCheck.outstandingBalance : 0;

  if (isCredit && matchedPatient) {
    patientName = matchedPatient.name;
    if (outstandingBalance > 0) {
      matchedPatient.amount_owed = roundCurrency(
        matchedPatient.amount_owed + outstandingBalance
      );
    }
    if (creditPaid > 0) {
      db.credit_payments = db.credit_payments ?? [];
      db.credit_payments.unshift({
        id: randomId('cp'),
        user_id: 'local-pharmacist-1',
        patient_id: matchedPatient.id,
        sale_id: saleId,
        amount: creditPaid,
        payment_type: 'initial_credit_payment',
        notes: `Initial payment for ${receiptNumber}`,
        idempotency_key: `sale_initial_credit_payment:${saleId}`,
        created_at: new Date().toISOString(),
      });
    }
  } else if (matchedPatient && !payload.patientName.trim()) {
    patientName = matchedPatient.name;
  }

  const createdSale: Sale = {
    id: saleId,
    receipt_number: receiptNumber,
    patient_id: payload.patientId,
    patient_name: patientName,
    doctor_name: payload.doctorName.trim(),
    payment_method: payload.paymentMethod,
    is_credit: isCredit,
    credit_paid: creditPaid,
    total_amount: totalAmount,
    total_profit: totalProfit,
    items_count: itemsCount,
    status: 'completed',
    void_reason: '',
    voided_at: null,
    idempotency_key: cleanIdemKey,
    created_at: new Date().toISOString(),
    items: saleItems,
  };

  db.sales.unshift(createdSale);
  writeLocalDb(db);
  return createdSale;
}

// ---------------------------------------------------------------------------
// VOID / CANCEL A COMPLETED SALE (RESTORES STOCK & REVERSES UNPAID CREDIT)
// ---------------------------------------------------------------------------

export async function voidSale(saleId: string, reason: string): Promise<string> {
  const cleanReason = reason.trim() || 'Canceled by pharmacist';

  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.rpc('void_sale', {
      p_sale_id: saleId,
      p_reason: cleanReason,
    });
    if (error) throw new Error(error.message);
    return typeof data === 'string' ? data : new Date().toISOString();
  }

  const db = readLocalDb();
  const sale = db.sales.find((s) => s.id === saleId);
  if (!sale) throw new Error('Sale not found.');
  if (sale.status === 'voided') {
    throw new Error('This sale is already canceled.');
  }

  db.medicine_batches = db.medicine_batches ?? [];

  // HIGH-1: Pre-validate ALL sale items BEFORE mutating any stock or credit
  // so a pre-conversion ordinary ('item') sale is NEVER partially restored or
  // miscounted as single tablets after converting that medicine to Break-Bulk.
  for (const item of sale.items) {
    if (!item.medicine_id) continue;
    const med = db.medicines.find((m) => m.id === item.medicine_id);
    if (med && med.break_bulk && (item.unit_type ?? 'item') === 'item') {
      throw new Error(
        `Cannot automatically void historical ordinary sale ${sale.receipt_number} for ${med.name} because this medicine has since been converted to Break-Bulk (tablets). Reconcile the returned stock manually so packs are not miscounted as single tablets.`
      );
    }
  }

  for (const item of sale.items) {
    if (!item.medicine_id) continue;
    const med = db.medicines.find((m) => m.id === item.medicine_id);
    if (med) {
      // Historical-safe restoration:
      // * 'strip' / 'pack' -> exact units_deducted
      // * 'item' / 'tablet' (incl. legacy rows where units_deducted defaulted to 1) -> exact quantity
      const restoreUnits =
        item.unit_type === 'strip' || item.unit_type === 'pack'
          ? Number(item.units_deducted ?? item.quantity)
          : Number(item.quantity);

      const qtyBefore = med.stock_quantity;
      const medBatches = db.medicine_batches.filter((b) => b.medicine_id === med.id);
      let targetBatch: MedicineBatch | undefined;
      let hasExactBatch = false;

      if (item.batch_id) {
        targetBatch = medBatches.find((b) => b.id === item.batch_id);
        if (targetBatch) hasExactBatch = true;
      }
      if (!targetBatch && medBatches.length > 0) {
        targetBatch =
          medBatches.find(
            (b) =>
              b.batch_number.trim().toLowerCase() ===
                (item.batch_number ?? '').trim().toLowerCase() &&
              b.expiry_date === item.expiry_date
          ) ??
          medBatches.find((b) => b.is_opening_balance) ??
          medBatches[0];
      }

      if (targetBatch) {
        targetBatch.quantity_remaining += restoreUnits;
        if (
          targetBatch.cost_remaining !== null &&
          targetBatch.cost_remaining !== undefined
        ) {
          const restoreCost =
            item.cost_total !== null && item.cost_total !== undefined
              ? roundCurrency(item.cost_total)
              : roundCurrency(targetBatch.unit_cost * restoreUnits);
          targetBatch.cost_remaining = roundCurrency(
            targetBatch.cost_remaining + restoreCost
          );
        }
        targetBatch.updated_at = new Date().toISOString();
        syncLocalMedicineFromBatches(db, med);
      } else {
        med.stock_quantity += restoreUnits;
      }
      const qtyAfter = med.stock_quantity;

      db.stock_movements = db.stock_movements ?? [];
      const idemKey = `sale_void_item:${item.id}`;
      if (!db.stock_movements.some((m) => m.idempotency_key === idemKey)) {
        const movementNotes = hasExactBatch
          ? item.unit_type === 'strip' || item.unit_type === 'pack'
            ? `Reversal of ${sale.receipt_number} (${item.quantity} ${item.unit_type} = ${restoreUnits} tablets)`
            : `Reversal of ${sale.receipt_number}`
          : targetBatch
            ? `Reversal of ${sale.receipt_number} (restored to batch ${targetBatch.batch_number}; original sale had no batch_id)`
            : `Reversal of ${sale.receipt_number}`;

        db.stock_movements.unshift({
          id: randomId('sm'),
          user_id: 'local-pharmacist-1',
          medicine_id: med.id,
          batch_id: hasExactBatch && targetBatch ? targetBatch.id : null,
          medicine_name: item.medicine_name || med.name,
          batch_number: item.batch_number || targetBatch?.batch_number || med.batch_number,
          expiry_date: item.expiry_date || targetBatch?.expiry_date || med.expiry_date,
          movement_type: 'sale_void',
          quantity_before: qtyBefore,
          quantity_changed: restoreUnits,
          quantity_after: qtyAfter,
          reference_id: sale.id,
          reference_type: 'sale',
          reason: cleanReason,
          notes: movementNotes,
          idempotency_key: idemKey,
          created_at: new Date().toISOString(),
        });
      }
    }
  }

  if (sale.is_credit && sale.patient_id) {
    const unpaid = Math.max(0, Number((sale.total_amount - sale.credit_paid).toFixed(2)));
    if (unpaid > 0) {
      const patient = db.patients.find((p) => p.id === sale.patient_id);
      if (patient) {
        patient.amount_owed = Math.max(
          0,
          Number((patient.amount_owed - unpaid).toFixed(2))
        );
      }
    }
  }

  const voidedAt = new Date().toISOString();
  sale.status = 'voided';
  sale.void_reason = cleanReason;
  sale.voided_at = voidedAt;
  writeLocalDb(db);
  return voidedAt;
}

// ---------------------------------------------------------------------------
// STOCK MOVEMENTS & ATOMIC STOCK ADJUSTMENTS
// ---------------------------------------------------------------------------

export interface AdjustMedicineStockPayload {
  medicineId: string;
  movementType: Exclude<StockMovementType, 'sale' | 'sale_void' | 'initial_stock'>;
  quantityChange: number;
  reason?: string;
  notes?: string;
  newBatchNumber?: string | null;
  newExpiryDate?: string | null;
  idempotencyKey?: string;
}

export interface AdjustMedicineStockResult {
  movementId: string | null;
  medicineId: string;
  stockQuantity: number;
  quantityBefore: number;
  quantityChanged: number;
  quantityAfter: number;
  duplicate: boolean;
}

export function createMovementIdempotencyKey(prefix = 'adj'): string {
  return `${prefix}:${randomId('key')}`;
}

export async function adjustMedicineStock(
  payload: AdjustMedicineStockPayload
): Promise<AdjustMedicineStockResult> {
  if (!Number.isInteger(payload.quantityChange) || payload.quantityChange === 0) {
    throw new Error('Stock change quantity must be a non-zero whole number.');
  }

  if (
    (payload.movementType === 'stock_received' ||
      payload.movementType === 'customer_return') &&
    payload.quantityChange < 0
  ) {
    throw new Error('Quantity must be greater than 0.');
  }

  if (
    (payload.movementType === 'damaged' || payload.movementType === 'expired') &&
    payload.quantityChange > 0
  ) {
    throw new Error('Damaged or expired stock must deduct quantity.');
  }

  const cleanReason = payload.reason?.trim() ?? '';
  if (!cleanReason) {
    throw new Error('Please provide a reason for this stock movement.');
  }

  const idempotencyKey =
    payload.idempotencyKey?.trim() || createMovementIdempotencyKey(payload.movementType);

  if (/:part:\d+$/.test(idempotencyKey)) {
    throw new Error('Invalid idempotency key format.');
  }

  if (isSupabaseConfigured && supabase) {
    const { data, error } = await supabase.rpc('adjust_medicine_stock', {
      p_medicine_id: payload.medicineId,
      p_movement_type: payload.movementType,
      p_quantity_change: payload.quantityChange,
      p_reason: cleanReason,
      p_notes: payload.notes?.trim() ?? '',
      p_new_batch_number: payload.newBatchNumber?.trim() || null,
      p_new_expiry_date: payload.newExpiryDate || null,
      p_idempotency_key: idempotencyKey,
    });
    if (error) throw new Error(error.message);
    return {
      movementId: (data?.movement_id as string | null) ?? null,
      medicineId: String(data?.medicine_id ?? payload.medicineId),
      stockQuantity: Number(data?.stock_quantity ?? 0),
      quantityBefore: Number(data?.quantity_before ?? 0),
      quantityChanged: Number(data?.quantity_changed ?? payload.quantityChange),
      quantityAfter: Number(data?.quantity_after ?? 0),
      duplicate: Boolean(data?.duplicate),
    };
  }

  const db = readLocalDb();
  db.stock_movements = db.stock_movements ?? [];
  const existing = db.stock_movements.find((m) => m.idempotency_key === idempotencyKey);
  if (existing) {
    const slices = db.stock_movements.filter(
      (m) =>
        m.idempotency_key === idempotencyKey ||
        Boolean(m.idempotency_key?.startsWith(`${idempotencyKey}:part:`))
    );
    const totalChanged = slices.reduce((sum, s) => sum + s.quantity_changed, 0);
    if (
      existing.medicine_id !== payload.medicineId ||
      existing.movement_type !== payload.movementType ||
      totalChanged !== payload.quantityChange
    ) {
      throw new Error(
        'Idempotency key was already used for a different medicine or stock operation.'
      );
    }
    const finalSlice = [...slices].sort((a, b) => {
      const idx = (k?: string | null) => {
        if (!k || k === idempotencyKey) return 1;
        const m = k.match(/:part:(\d+)$/);
        return m ? Number(m[1]) : 1;
      };
      return idx(b.idempotency_key) - idx(a.idempotency_key);
    })[0];
    const currentMed = db.medicines.find((m) => m.id === payload.medicineId);
    return {
      movementId: existing.id,
      medicineId: payload.medicineId,
      stockQuantity: currentMed?.stock_quantity ?? finalSlice.quantity_after,
      quantityBefore: existing.quantity_before,
      quantityChanged: totalChanged,
      quantityAfter: finalSlice.quantity_after,
      duplicate: true,
    };
  }

  const med = db.medicines.find((m) => m.id === payload.medicineId);
  if (!med) throw new Error('Medicine not found.');

  db.medicine_batches = db.medicine_batches ?? [];
  const nowIso = new Date().toISOString();
  const todayStr = nowIso.slice(0, 10);
  const targetBatchNo = payload.newBatchNumber?.trim() || null;
  const targetExpiry = payload.newExpiryDate || null;
  const qtyBefore = med.stock_quantity;
  const refTypeMap: Record<AdjustMedicineStockPayload['movementType'], string> = {
    stock_received: 'restock',
    manual_adjustment: 'adjustment',
    damaged: 'damage',
    expired: 'expiry',
    customer_return: 'return',
  };
  const refType = refTypeMap[payload.movementType];
  let firstMovementId: string | null = null;
  let qtyAfter = qtyBefore;

  if (payload.movementType === 'stock_received') {
    const cleanBatch = targetBatchNo || med.batch_number || 'OPENING-BATCH';
    const cleanExpiry = targetExpiry || med.expiry_date;

    const addedCost =
      med.break_bulk &&
      med.pack_cost !== null &&
      med.pack_cost !== undefined &&
      (med.units_per_pack ?? 0) > 0
        ? roundCurrency((med.pack_cost * payload.quantityChange) / Number(med.units_per_pack))
        : roundCurrency(med.cost_price * payload.quantityChange);

    let receivedBatch = db.medicine_batches.find(
      (b) =>
        b.medicine_id === med.id &&
        b.batch_number.trim().toLowerCase() === cleanBatch.toLowerCase() &&
        b.expiry_date === cleanExpiry
    );
    if (receivedBatch) {
      const prevRecv = receivedBatch.quantity_received;
      const prevRem = receivedBatch.quantity_remaining;
      receivedBatch.quantity_received += payload.quantityChange;
      receivedBatch.quantity_remaining += payload.quantityChange;
      if (
        (med.break_bulk && med.pack_cost !== null && med.pack_cost !== undefined) ||
        (receivedBatch.cost_remaining !== null && receivedBatch.cost_remaining !== undefined)
      ) {
        receivedBatch.total_acquisition_cost = roundCurrency(
          (receivedBatch.total_acquisition_cost ?? roundCurrency(prevRecv * receivedBatch.unit_cost)) +
            addedCost
        );
        receivedBatch.cost_remaining = roundCurrency(
          (receivedBatch.cost_remaining ?? roundCurrency(prevRem * receivedBatch.unit_cost)) +
            addedCost
        );
      }
      receivedBatch.updated_at = nowIso;
    } else {
      receivedBatch = {
        id: randomId('bat'),
        user_id: 'local-pharmacist-1',
        medicine_id: med.id,
        batch_number: cleanBatch,
        expiry_date: cleanExpiry,
        quantity_received: payload.quantityChange,
        quantity_remaining: payload.quantityChange,
        unit_cost: med.cost_price,
        total_acquisition_cost:
          med.break_bulk && med.pack_cost !== null && med.pack_cost !== undefined
            ? addedCost
            : null,
        cost_remaining:
          med.break_bulk && med.pack_cost !== null && med.pack_cost !== undefined
            ? addedCost
            : null,
        selling_price: med.selling_price,
        supplier_id: med.supplier_id,
        supplier_name: med.supplier_name,
        is_opening_balance: false,
        idempotency_key: `adj_batch:${idempotencyKey}`,
        created_at: nowIso,
        updated_at: nowIso,
      };
      db.medicine_batches.push(receivedBatch);
    }

    qtyAfter = syncLocalMedicineFromBatches(db, med);
    firstMovementId = randomId('sm');
    db.stock_movements.unshift({
      id: firstMovementId,
      user_id: 'local-pharmacist-1',
      medicine_id: med.id,
      batch_id: receivedBatch.id,
      medicine_name: med.name,
      batch_number: receivedBatch.batch_number,
      expiry_date: receivedBatch.expiry_date,
      movement_type: payload.movementType,
      quantity_before: qtyBefore,
      quantity_changed: payload.quantityChange,
      quantity_after: qtyAfter,
      reference_id: med.id,
      reference_type: refType,
      reason: cleanReason,
      notes: payload.notes?.trim() ?? '',
      idempotency_key: idempotencyKey,
      created_at: nowIso,
    });
  } else if (payload.quantityChange > 0) {
    const medBatches = db.medicine_batches.filter((b) => b.medicine_id === med.id);
    if (medBatches.length === 0) {
      throw new Error(`No batch record found for ${med.name}. Please reconcile stock first.`);
    }
    const targetBatch = medBatches.slice().sort((a, b) => {
      const rank = (x: MedicineBatch) => {
        if (
          targetBatchNo &&
          x.batch_number.trim().toLowerCase() === targetBatchNo.toLowerCase() &&
          (!targetExpiry || x.expiry_date === targetExpiry)
        ) {
          return 0;
        }
        if (x.quantity_remaining > 0 && x.expiry_date >= todayStr) return 1;
        if (x.quantity_remaining > 0) return 2;
        if (x.is_opening_balance) return 3;
        return 4;
      };
      const rDiff = rank(a) - rank(b);
      if (rDiff !== 0) return rDiff;
      if (a.quantity_remaining > 0 && b.quantity_remaining > 0) {
        const expDiff = a.expiry_date.localeCompare(b.expiry_date);
        if (expDiff !== 0) return expDiff;
      }
      const createdDiff = b.created_at.localeCompare(a.created_at);
      if (createdDiff !== 0) return createdDiff;
      return a.id.localeCompare(b.id);
    })[0];

    // HIGH-3: Use target batch's own recorded acquisition cost basis BEFORE mutating quantity_remaining
    if (targetBatch.cost_remaining !== null && targetBatch.cost_remaining !== undefined) {
      const added = computeLocalBatchOwnedAddedCost(
        med,
        targetBatch,
        payload.quantityChange,
        payload.movementType
      );
      targetBatch.cost_remaining = roundCurrency(targetBatch.cost_remaining + added);
    }
    targetBatch.quantity_remaining += payload.quantityChange;
    targetBatch.updated_at = nowIso;
    qtyAfter = syncLocalMedicineFromBatches(db, med);

    firstMovementId = randomId('sm');
    db.stock_movements.unshift({
      id: firstMovementId,
      user_id: 'local-pharmacist-1',
      medicine_id: med.id,
      batch_id: targetBatch.id,
      medicine_name: med.name,
      batch_number: targetBatch.batch_number,
      expiry_date: targetBatch.expiry_date,
      movement_type: payload.movementType,
      quantity_before: qtyBefore,
      quantity_changed: payload.quantityChange,
      quantity_after: qtyAfter,
      reference_id: med.id,
      reference_type: refType,
      reason: cleanReason,
      notes: payload.notes?.trim() ?? '',
      idempotency_key: idempotencyKey,
      created_at: nowIso,
    });
  } else {
    // MEDIUM-3: Multi-batch deduction mirroring PostgreSQL adjust_medicine_stock
    // (honors target batch, expired-first for 'expired', FEFO order, per-batch
    // :part:N stock_movements with batch_id, and proportional cost_remaining).
    const medBatches = db.medicine_batches.filter((b) => b.medicine_id === med.id);
    const totalBatchStock = medBatches.reduce((sum, b) => sum + b.quantity_remaining, 0);
    if (totalBatchStock < Math.abs(payload.quantityChange)) {
      throw new Error(
        `Not enough stock for ${med.name} (available: ${totalBatchStock}, attempted change: ${payload.quantityChange}).`
      );
    }

    let remToDeduct = Math.abs(payload.quantityChange);
    const openBatches = medBatches
      .filter((b) => b.quantity_remaining > 0)
      .sort((a, b) => {
        const rank = (x: MedicineBatch) => {
          if (
            targetBatchNo &&
            x.batch_number.trim().toLowerCase() === targetBatchNo.toLowerCase() &&
            (!targetExpiry || x.expiry_date === targetExpiry)
          ) {
            return 0;
          }
          if (payload.movementType === 'expired' && x.expiry_date < todayStr) return 1;
          return 2;
        };
        const rDiff = rank(a) - rank(b);
        if (rDiff !== 0) return rDiff;
        const expDiff = a.expiry_date.localeCompare(b.expiry_date);
        if (expDiff !== 0) return expDiff;
        const createdDiff = a.created_at.localeCompare(b.created_at);
        if (createdDiff !== 0) return createdDiff;
        return a.id.localeCompare(b.id);
      });

    let partIdx = 0;
    for (const batch of openBatches) {
      if (remToDeduct <= 0) break;
      const batchQtyBefore = batch.quantity_remaining;
      const take = Math.min(remToDeduct, batchQtyBefore);
      partIdx += 1;
      const aggBefore = med.stock_quantity;

      if (batch.cost_remaining !== null && batch.cost_remaining !== undefined) {
        const sliceCost =
          take === batchQtyBefore
            ? roundCurrency(batch.cost_remaining)
            : Math.min(
                roundCurrency(batch.cost_remaining),
                roundCurrency((batch.cost_remaining * take) / batchQtyBefore)
              );
        batch.cost_remaining = Math.max(0, roundCurrency(batch.cost_remaining - sliceCost));
      }

      batch.quantity_remaining -= take;
      batch.updated_at = nowIso;
      qtyAfter = syncLocalMedicineFromBatches(db, med);

      const movId = randomId('sm');
      if (!firstMovementId) firstMovementId = movId;
      const sliceKey = partIdx === 1 ? idempotencyKey : `${idempotencyKey}:part:${partIdx}`;
      db.stock_movements.unshift({
        id: movId,
        user_id: 'local-pharmacist-1',
        medicine_id: med.id,
        batch_id: batch.id,
        medicine_name: med.name,
        batch_number: batch.batch_number,
        expiry_date: batch.expiry_date,
        movement_type: payload.movementType,
        quantity_before: aggBefore,
        quantity_changed: -take,
        quantity_after: qtyAfter,
        reference_id: med.id,
        reference_type: refType,
        reason: cleanReason,
        notes: payload.notes?.trim() ?? '',
        idempotency_key: sliceKey,
        created_at: nowIso,
      });

      remToDeduct -= take;
    }

    if (remToDeduct > 0) {
      throw new Error(
        `Could not allocate full deduction for ${med.name} across available batches.`
      );
    }
  }
  med.updated_at = nowIso;
  writeLocalDb(db);

  return {
    movementId: firstMovementId,
    medicineId: med.id,
    stockQuantity: qtyAfter,
    quantityBefore: qtyBefore,
    quantityChanged: payload.quantityChange,
    quantityAfter: qtyAfter,
    duplicate: false,
  };
}

export interface StockMovementFilters {
  movementType?: StockMovementType | 'all';
  batchNumber?: string;
  startIso?: string;
  endIso?: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapStockMovementRow(row: any): StockMovement {
  return {
    id: row.id,
    user_id: row.user_id,
    medicine_id: row.medicine_id ?? null,
    batch_id: row.batch_id ?? null,
    medicine_name: row.medicine_name ?? 'Unknown Medicine',
    batch_number: row.batch_number ?? '',
    expiry_date: row.expiry_date ?? null,
    movement_type: row.movement_type as StockMovementType,
    quantity_before: Number(row.quantity_before ?? 0),
    quantity_changed: Number(row.quantity_changed ?? 0),
    quantity_after: Number(row.quantity_after ?? 0),
    reference_id: row.reference_id ?? null,
    reference_type: row.reference_type ?? '',
    reason: row.reason ?? '',
    notes: row.notes ?? '',
    idempotency_key: row.idempotency_key ?? null,
    created_at: row.created_at,
  };
}

const STOCK_MOVEMENT_PAGE_SIZE = 1000;

interface StockPageResult<T> {
  data: T[] | null;
  error: { message: string } | null;
}

async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<StockPageResult<T>>
): Promise<T[]> {
  const rows: T[] = [];
  let from = 0;

  while (true) {
    const to = from + STOCK_MOVEMENT_PAGE_SIZE - 1;
    const { data, error } = await fetchPage(from, to);
    if (error) throw new Error(error.message);
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < STOCK_MOVEMENT_PAGE_SIZE) break;
    from += STOCK_MOVEMENT_PAGE_SIZE;
  }

  return rows;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapSaleItemRow(row: any): SaleItem {
  return {
    id: row.id,
    sale_id: row.sale_id,
    medicine_id: row.medicine_id,
    medicine_name: row.medicine_name,
    generic_name: row.generic_name ?? '',
    strength: row.strength ?? '',
    batch_number: row.batch_number,
    expiry_date: row.expiry_date,
    batch_id: row.batch_id ?? null,
    dosage_instruction: row.dosage_instruction ?? '',
    quantity: Number(row.quantity),
    unit_price: Number(row.unit_price),
    unit_cost: Number(row.unit_cost),
    cost_total:
      row.cost_total !== null && row.cost_total !== undefined
        ? Number(row.cost_total)
        : null,
    line_total: Number(row.line_total),
    requires_prescription: Boolean(row.requires_prescription),
    unit_type: (row.unit_type as SaleUnitType | undefined) ?? 'item',
    units_deducted:
      row.units_deducted !== null && row.units_deducted !== undefined
        ? Number(row.units_deducted)
        : Number(row.quantity),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapSaleRow(row: any, itemsBySaleId: Map<string, SaleItem[]>): Sale {
  return {
    id: row.id,
    receipt_number: row.receipt_number,
    patient_id: row.patient_id,
    patient_name: row.patient_name ?? 'Walk-in Customer',
    doctor_name: row.doctor_name ?? '',
    payment_method: row.payment_method as PaymentMethod,
    is_credit: Boolean(row.is_credit),
    credit_paid: Number(row.credit_paid ?? 0),
    total_amount: Number(row.total_amount ?? 0),
    total_profit: Number(row.total_profit ?? 0),
    items_count: Number(row.items_count ?? 0),
    status: row.status === 'voided' ? 'voided' : 'completed',
    void_reason: row.void_reason ?? '',
    voided_at: row.voided_at ?? null,
    created_at: row.created_at,
    items: itemsBySaleId.get(row.id) ?? [],
  };
}

export async function loadStockMovements(
  filters: StockMovementFilters = {}
): Promise<StockMovement[]> {
  if (isSupabaseConfigured && supabase) {
    const client = supabase;
    const rows = await fetchAllPages((from, to) => {
      let query = client
        .from('stock_movements')
        .select('*')
        .order('created_at', { ascending: false })
        .order('id', { ascending: true });

      if (filters.movementType && filters.movementType !== 'all') {
        query = query.eq('movement_type', filters.movementType);
      }
      if (filters.batchNumber && filters.batchNumber !== 'all') {
        query = query.eq('batch_number', filters.batchNumber);
      }
      if (filters.startIso) {
        query = query.gte('created_at', filters.startIso);
      }
      if (filters.endIso) {
        query = query.lte('created_at', filters.endIso);
      }
      return query.range(from, to);
    });
    return rows.map(mapStockMovementRow);
  }

  const db = readLocalDb();
  const list = db.stock_movements ?? [];
  const startMs = filters.startIso ? new Date(filters.startIso).getTime() : null;
  const endMs = filters.endIso ? new Date(filters.endIso).getTime() : null;

  return list
    .filter((m) => {
      if (filters.movementType && filters.movementType !== 'all' && m.movement_type !== filters.movementType) {
        return false;
      }
      if (filters.batchNumber && filters.batchNumber !== 'all' && m.batch_number !== filters.batchNumber) {
        return false;
      }
      const t = new Date(m.created_at).getTime();
      if (startMs !== null && t < startMs) return false;
      if (endMs !== null && t > endMs) return false;
      return true;
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export async function loadSaleById(saleId: string): Promise<Sale | null> {
  if (isSupabaseConfigured && supabase) {
    const [saleRes, itemsRes] = await Promise.all([
      supabase.from('sales').select('*').eq('id', saleId).maybeSingle(),
      supabase.from('sale_items').select('*').eq('sale_id', saleId).order('id', { ascending: true }),
    ]);
    if (saleRes.error) throw new Error(saleRes.error.message);
    if (itemsRes.error) throw new Error(itemsRes.error.message);
    if (!saleRes.data) return null;

    const itemsBySaleId = new Map<string, SaleItem[]>();
    itemsBySaleId.set(
      saleId,
      (itemsRes.data ?? []).map(mapSaleItemRow)
    );
    return mapSaleRow(saleRes.data, itemsBySaleId);
  }

  const db = readLocalDb();
  return db.sales.find((s) => s.id === saleId) ?? null;
}

/**
 * Loads sales and their embedded sale_items for a specific UTC ISO time window
 * (typically a single local business day) without N+1 queries or unrelated history.
 */
export async function loadSalesForDateRange(
  startIso: string,
  endIso: string
): Promise<Sale[]> {
  if (isSupabaseConfigured && supabase) {
    const client = supabase;
    const rows = await fetchAllPages((from, to) =>
      client
        .from('sales')
        .select('*, sale_items(*)')
        .gte('created_at', startIso)
        .lte('created_at', endIso)
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to)
    );

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return rows.map((row: any) => {
      const itemsBySaleId = new Map<string, SaleItem[]>();
      const embedded = Array.isArray(row.sale_items) ? row.sale_items : [];
      itemsBySaleId.set(row.id, embedded.map(mapSaleItemRow));
      return mapSaleRow(row, itemsBySaleId);
    });
  }

  const db = readLocalDb();
  const startMs = new Date(startIso).getTime();
  const endMs = new Date(endIso).getTime();
  return db.sales
    .filter((s) => {
      const ts = new Date(s.created_at).getTime();
      return !Number.isNaN(ts) && ts >= startMs && ts <= endMs;
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

// ---------------------------------------------------------------------------
// MEDICINE BATCHES (READ-ONLY VIEWER — V2.03.01)
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapMedicineBatchRow(row: any): MedicineBatch {
  return {
    id: row.id,
    user_id: row.user_id,
    medicine_id: row.medicine_id,
    batch_number: row.batch_number ?? '',
    expiry_date: row.expiry_date,
    quantity_received: Number(row.quantity_received ?? 0),
    quantity_remaining: Number(row.quantity_remaining ?? 0),
    unit_cost: Number(row.unit_cost ?? 0),
    total_acquisition_cost:
      row.total_acquisition_cost !== null && row.total_acquisition_cost !== undefined
        ? Number(row.total_acquisition_cost)
        : null,
    cost_remaining:
      row.cost_remaining !== null && row.cost_remaining !== undefined
        ? Number(row.cost_remaining)
        : null,
    selling_price: Number(row.selling_price ?? 0),
    supplier_id: row.supplier_id ?? null,
    supplier_name: row.supplier_name ?? '',
    is_opening_balance: Boolean(row.is_opening_balance),
    idempotency_key: row.idempotency_key ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export class BatchesNotMigratedError extends Error {
  constructor(message = 'medicine_batches table is not available yet.') {
    super(message);
    this.name = 'BatchesNotMigratedError';
  }
}

export async function loadMedicineBatches(
  medicineId?: string
): Promise<MedicineBatch[]> {
  if (isSupabaseConfigured && supabase) {
    const client = supabase;
    const rows: unknown[] = [];
    let from = 0;

    while (true) {
      const to = from + STOCK_MOVEMENT_PAGE_SIZE - 1;
      let query = client
        .from('medicine_batches')
        .select('*')
        .order('expiry_date', { ascending: true })
        .order('created_at', { ascending: true })
        .order('id', { ascending: true });

      if (medicineId) {
        query = query.eq('medicine_id', medicineId);
      }

      const { data, error } = await query.range(from, to);
      if (error) {
        if (classifyBatchFoundationError(error) === 'missing') {
          throw new BatchesNotMigratedError(error.message);
        }
        throw new Error(error.message);
      }
      const batch = data ?? [];
      rows.push(...batch);
      if (batch.length < STOCK_MOVEMENT_PAGE_SIZE) break;
      from += STOCK_MOVEMENT_PAGE_SIZE;
    }

    return rows.map(mapMedicineBatchRow);
  }

  const db = readLocalDb();
  const stored = db.medicine_batches ?? [];
  const filteredStored = medicineId
    ? stored.filter((b) => b.medicine_id === medicineId)
    : stored;

  // For local preview compatibility, reflect each existing medicine as an
  // opening batch when no stored batches exist for it yet (read-only view).
  const coveredMedIds = new Set(filteredStored.map((b) => b.medicine_id));
  const targetMeds = medicineId
    ? db.medicines.filter((m) => m.id === medicineId)
    : db.medicines;

  const fallbackBatches: MedicineBatch[] = targetMeds
    .filter((m) => !coveredMedIds.has(m.id))
    .map((m) => ({
      id: `local-opening-${m.id}`,
      user_id: 'local-pharmacist-1',
      medicine_id: m.id,
      batch_number: m.batch_number || 'OPENING-BATCH',
      expiry_date: m.expiry_date,
      quantity_received: m.stock_quantity,
      quantity_remaining: m.stock_quantity,
      unit_cost: m.cost_price,
      selling_price: m.selling_price,
      supplier_id: m.supplier_id,
      supplier_name: m.supplier_name,
      is_opening_balance: true,
      idempotency_key: `opening_batch:${m.id}`,
      created_at: m.created_at,
      updated_at: m.updated_at,
    }));

  return [...filteredStored, ...fallbackBatches].sort((a, b) => {
    const expCmp = a.expiry_date.localeCompare(b.expiry_date);
    if (expCmp !== 0) return expCmp;
    return a.created_at.localeCompare(b.created_at);
  });
}
