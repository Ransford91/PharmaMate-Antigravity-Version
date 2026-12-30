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
  parsePaymentAmount,
  roundCurrency,
  validateCheckoutPayment,
} from './checkoutPayment';
import { generateReceiptNumber, getExpiryStatus } from './format';
import { createSeedDatabase, type LocalDatabase } from './localSeed';
import { isSupabaseConfigured, supabase } from './supabase';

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
        line_total: Number(row.line_total),
        requires_prescription: Boolean(row.requires_prescription),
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

    const medicines: Medicine[] = (medicinesRes.data ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      generic_name: row.generic_name,
      brand: row.brand ?? '',
      category: row.category,
      strength: row.strength ?? '',
      selling_price: Number(row.selling_price),
      cost_price: Number(row.cost_price ?? 0),
      stock_quantity: Number(row.stock_quantity),
      batch_number: row.batch_number,
      expiry_date: row.expiry_date,
      supplier_id: row.supplier_id,
      supplier_name: row.supplier_name ?? '',
      requires_prescription: Boolean(row.requires_prescription),
      is_archived: Boolean(row.is_archived),
      archived_at: row.archived_at ?? null,
      archived_reason: row.archived_reason ?? '',
      created_at: row.created_at,
      updated_at: row.updated_at,
    }));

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
    const row = rpcData as Record<string, unknown>;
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
      is_archived: Boolean(row.is_archived),
      archived_at: (row.archived_at as string | null) ?? null,
      archived_reason: String(row.archived_reason ?? ''),
      created_at: String(row.created_at),
      updated_at: row.updated_at ? String(row.updated_at) : undefined,
    };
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
    return {
      ...data,
      selling_price: Number(data.selling_price),
      cost_price: Number(data.cost_price),
      stock_quantity: Number(data.stock_quantity),
      requires_prescription: Boolean(data.requires_prescription),
    };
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

export async function completeSale(payload: CheckoutPayload): Promise<Sale> {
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
    if (hasStripOrPack) {
      throw new Error(
        'Selling by Strip or Pack needs a quick Supabase database update first so receipts and stock stay accurate. Single tablets work now — ask me when you are ready to update Supabase.'
      );
    }

    const rpcItems = payload.cart.map((item) => ({
      medicine_id: item.medicine.id,
      quantity: item.quantity,
      dosage_instruction: item.dosage_instruction.trim(),
    }));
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
      items: (itemsRes.data ?? []).map((row) => ({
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
        line_total: Number(row.line_total),
        requires_prescription: Boolean(row.requires_prescription),
      })),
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
  const localRequestedByMed = new Map<string, number>();
  let authoritativeTotal = 0;
  for (const cartItem of payload.cart) {
    const med = db.medicines.find((m) => m.id === cartItem.medicine.id);
    if (!med) throw new Error(`Medicine not found: ${cartItem.medicine.name}`);
    if (getExpiryStatus(med.expiry_date) === 'expired') {
      throw new Error(`Expired! Cannot sell ${med.name}`);
    }
    const tabletsToDeduct = cartItem.quantity * (cartItem.tablets_per_unit ?? 1);
    const totalUsed = (localRequestedByMed.get(med.id) ?? 0) + tabletsToDeduct;
    localRequestedByMed.set(med.id, totalUsed);
    if (med.stock_quantity < totalUsed) {
      throw new Error(`Only ${med.stock_quantity} left in stock for ${med.name}.`);
    }
    const unitPrice = cartItem.unit_price ?? med.selling_price;
    authoritativeTotal = roundCurrency(
      authoritativeTotal + roundCurrency(unitPrice * cartItem.quantity)
    );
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

  for (const cartItem of payload.cart) {
    const med = db.medicines.find((m) => m.id === cartItem.medicine.id)!;
    const tabletsToDeduct = cartItem.quantity * (cartItem.tablets_per_unit ?? 1);
    const unitPrice = cartItem.unit_price ?? med.selling_price;
    const lineTotal = roundCurrency(unitPrice * cartItem.quantity);
    const lineProfit = roundCurrency(
      (unitPrice - med.cost_price * (cartItem.tablets_per_unit ?? 1)) * cartItem.quantity
    );
    totalAmount = roundCurrency(totalAmount + lineTotal);
    totalProfit = roundCurrency(totalProfit + lineProfit);
    itemsCount += cartItem.quantity;

    const saleItemId = randomId('si');
    const qtyBefore = med.stock_quantity;
    med.stock_quantity -= tabletsToDeduct;
    const qtyAfter = med.stock_quantity;

    db.stock_movements = db.stock_movements ?? [];
    db.stock_movements.unshift({
      id: randomId('sm'),
      user_id: 'local-pharmacist-1',
      medicine_id: med.id,
      medicine_name: med.name,
      batch_number: med.batch_number,
      expiry_date: med.expiry_date,
      movement_type: 'sale',
      quantity_before: qtyBefore,
      quantity_changed: -tabletsToDeduct,
      quantity_after: qtyAfter,
      reference_id: saleId,
      reference_type: 'sale',
      reason: `Sale ${receiptNumber}`,
      notes: cartItem.dosage_instruction.trim(),
      idempotency_key: `sale_item:${saleItemId}`,
      created_at: new Date().toISOString(),
    });

    saleItems.push({
      id: saleItemId,
      sale_id: saleId,
      medicine_id: med.id,
      medicine_name: cartItem.unit_label
        ? `${med.name} (${cartItem.unit_label})`
        : med.name,
      generic_name: med.generic_name,
      strength: med.strength,
      batch_number: med.batch_number,
      expiry_date: med.expiry_date,
      dosage_instruction: cartItem.dosage_instruction.trim(),
      quantity: cartItem.quantity,
      unit_price: unitPrice,
      unit_cost: roundCurrency(med.cost_price * (cartItem.tablets_per_unit ?? 1)),
      line_total: lineTotal,
      requires_prescription: med.requires_prescription,
    });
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

  for (const item of sale.items) {
    if (!item.medicine_id) continue;
    const med = db.medicines.find((m) => m.id === item.medicine_id);
    if (med) {
      const qtyBefore = med.stock_quantity;
      med.stock_quantity += item.quantity;
      const qtyAfter = med.stock_quantity;
      db.stock_movements = db.stock_movements ?? [];
      const idemKey = `sale_void_item:${item.id}`;
      if (!db.stock_movements.some((m) => m.idempotency_key === idemKey)) {
        db.stock_movements.unshift({
          id: randomId('sm'),
          user_id: 'local-pharmacist-1',
          medicine_id: med.id,
          medicine_name: item.medicine_name || med.name,
          batch_number: item.batch_number || med.batch_number,
          expiry_date: item.expiry_date || med.expiry_date,
          movement_type: 'sale_void',
          quantity_before: qtyBefore,
          quantity_changed: item.quantity,
          quantity_after: qtyAfter,
          reference_id: sale.id,
          reference_type: 'sale',
          reason: cleanReason,
          notes: `Reversal of ${sale.receipt_number}`,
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

  const qtyBefore = med.stock_quantity;
  const qtyAfter = qtyBefore + payload.quantityChange;
  if (qtyAfter < 0) {
    throw new Error(
      `Not enough stock for ${med.name} (available: ${qtyBefore}, attempted change: ${payload.quantityChange}).`
    );
  }

  med.stock_quantity = qtyAfter;
  if (payload.movementType === 'stock_received') {
    if (payload.newBatchNumber?.trim()) med.batch_number = payload.newBatchNumber.trim();
    if (payload.newExpiryDate) med.expiry_date = payload.newExpiryDate;
  }
  med.updated_at = new Date().toISOString();

  const refTypeMap: Record<AdjustMedicineStockPayload['movementType'], string> = {
    stock_received: 'restock',
    manual_adjustment: 'adjustment',
    damaged: 'damage',
    expired: 'expiry',
    customer_return: 'return',
  };
  const movement: StockMovement = {
    id: randomId('sm'),
    user_id: 'local-pharmacist-1',
    medicine_id: med.id,
    medicine_name: med.name,
    batch_number: med.batch_number,
    expiry_date: med.expiry_date,
    movement_type: payload.movementType,
    quantity_before: qtyBefore,
    quantity_changed: payload.quantityChange,
    quantity_after: qtyAfter,
    reference_id: med.id,
    reference_type: refTypeMap[payload.movementType],
    reason: cleanReason,
    notes: payload.notes?.trim() ?? '',
    idempotency_key: idempotencyKey,
    created_at: new Date().toISOString(),
  };
  db.stock_movements.unshift(movement);
  writeLocalDb(db);

  return {
    movementId: movement.id,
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
    line_total: Number(row.line_total),
    requires_prescription: Boolean(row.requires_prescription),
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
