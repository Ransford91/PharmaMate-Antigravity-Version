import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  createMemoryLocalStorage,
  loadStore,
  mockState,
  registerSupabaseMockHooks,
  repoRoot,
} from './helpers/supabaseMock.mjs';

registerSupabaseMockHooks();

const {
  formatSaleItemQuantitySummary,
  formatShortGHS,
  getBreakBulkConfigForMedicine,
  getLegacyLocalBreakBulkConfig,
  saveBreakBulkConfig,
  validateBreakBulkInputs,
} = await import('../src/lib/breakBulk.ts');
const { buildReceiptWhatsAppText } = await import('../src/lib/format.ts');
const {
  buildDailyMedicineSummary,
  buildTransactionMedicineSummary,
  buildWeeklyTopSellingMedicines,
} = await import('../src/lib/salesAnalytics.ts');

const sqlV20303Path = path.join(
  repoRoot,
  'supabase',
  'V2_03_03_break_bulk_support.sql'
);
const sqlV20303 = fs.readFileSync(sqlV20303Path, 'utf8');

function setupBreakBulkLocalFixture(overrides = {}) {
  globalThis.localStorage = createMemoryLocalStorage();

  const medBreakBulk = {
    id: 'med-bb-1',
    name: 'Lonart DS',
    generic_name: 'Artemether + Lumefantrine',
    brand: 'Bliss GVS',
    category: 'Antimalarial',
    strength: '80/480mg',
    selling_price: 1.5,
    cost_price: 0.5,
    stock_quantity: 120,
    batch_number: 'BN-LON-A',
    expiry_date: '2028-06-30',
    supplier_id: null,
    supplier_name: 'Kinapharma',
    requires_prescription: false,
    is_archived: false,
    break_bulk: true,
    units_per_pack: 100,
    tablets_per_strip: 10,
    pack_price: 80,
    strip_price: 10,
    tablet_price: 1.5,
    created_at: '2026-12-01T00:00:00Z',
    ...(overrides.medBreakBulk ?? {}),
  };

  const medOrdinary = {
    id: 'med-ord-1',
    name: 'Paracetamol Syrup',
    generic_name: 'Paracetamol',
    brand: 'Ernest',
    category: 'Syrup',
    strength: '100ml',
    selling_price: 15,
    cost_price: 9,
    stock_quantity: 10,
    batch_number: 'BN-SYR-1',
    expiry_date: '2028-09-01',
    supplier_id: null,
    supplier_name: 'Ernest Chemists',
    requires_prescription: false,
    is_archived: false,
    break_bulk: false,
    units_per_pack: null,
    tablets_per_strip: null,
    pack_price: null,
    strip_price: null,
    tablet_price: null,
    created_at: '2026-12-01T00:00:00Z',
    ...(overrides.medOrdinary ?? {}),
  };

  const db = {
    users: [
      {
        id: 'local-pharmacist-1',
        email: 'test@pharmamate.gh',
        password: 'secret',
      },
    ],
    profiles: {
      'local-pharmacist-1': {
        id: 'local-pharmacist-1',
        pharmacy_name: 'Test Pharmacy',
        pharmacist_name: 'Pharm. Test',
        license_number: 'LIC-1',
        phone: '0240000000',
        location: 'Accra',
        currency: 'GH¢',
      },
    },
    suppliers: [],
    medicines: [medBreakBulk, medOrdinary],
    medicine_batches: overrides.medicine_batches ?? [
      {
        id: 'batch-bb-open',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-bb-1',
        batch_number: 'BN-LON-A',
        expiry_date: '2028-06-30',
        quantity_received: 120,
        quantity_remaining: 120,
        unit_cost: 0.5,
        selling_price: 1.5,
        supplier_id: null,
        supplier_name: 'Kinapharma',
        is_opening_balance: true,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
      {
        id: 'batch-bb-depleted',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-bb-1',
        batch_number: 'BN-LON-OLD',
        expiry_date: '2027-01-31',
        quantity_received: 50,
        quantity_remaining: 0,
        unit_cost: 0.35,
        selling_price: 1.2,
        supplier_id: null,
        supplier_name: 'Kinapharma',
        is_opening_balance: false,
        created_at: '2026-10-01T00:00:00Z',
        updated_at: '2026-11-01T00:00:00Z',
      },
      {
        id: 'batch-ord-1',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-ord-1',
        batch_number: 'BN-SYR-1',
        expiry_date: '2028-09-01',
        quantity_received: 10,
        quantity_remaining: 10,
        unit_cost: 9,
        selling_price: 15,
        supplier_id: null,
        supplier_name: 'Ernest Chemists',
        is_opening_balance: true,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
    ],
    patients: [
      {
        id: 'pat-1',
        name: 'Kwame Mensah',
        phone: '0244123456',
        amount_owed: 0,
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
    sales: overrides.sales ?? [],
    credit_payments: [],
    stock_movements: [],
  };

  globalThis.localStorage.setItem('pharmamate_pos_local_db_v1', JSON.stringify(db));
  globalThis.localStorage.setItem(
    'pharmamate_pos_local_session_v1',
    JSON.stringify({ id: 'local-pharmacist-1', email: 'test@pharmamate.gh' })
  );

  return { medBreakBulk, medOrdinary };
}

function readLocalDb() {
  return JSON.parse(globalThis.localStorage.getItem('pharmamate_pos_local_db_v1'));
}

// ============================================================================
// 1. Whole-number conversion validation & Pack Cost calculation
// ============================================================================

test('1. validateBreakBulkInputs enforces whole-number tablet-per-strip ratio and valid money precision', () => {
  const valid = validateBreakBulkInputs({
    packPrice: 80,
    tabletsInPack: 100,
    stripsInPack: 10,
    stripPrice: 10,
    tabletPrice: 1.5,
    packCost: 50,
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.tabletsPerStrip, 10);
  assert.equal(valid.tabletCost, 0.5);

  const valid24 = validateBreakBulkInputs({
    packPrice: 36,
    tabletsInPack: 24,
    stripsInPack: 4,
    stripPrice: 10,
    tabletPrice: 2,
    packCost: null,
  });
  assert.equal(valid24.valid, true);
  assert.equal(valid24.tabletsPerStrip, 6);
  assert.equal(valid24.tabletCost, null);

  // Rejects non-divisible pack/strip count (25 / 2 = 12.5)
  const nonDivisible = validateBreakBulkInputs({
    packPrice: 50,
    tabletsInPack: 25,
    stripsInPack: 2,
    stripPrice: 30,
    tabletPrice: 3,
    packCost: 30,
  });
  assert.equal(nonDivisible.valid, false);
  assert.match(nonDivisible.error, /divide evenly/i);

  // Rejects strips > tablets
  const moreStrips = validateBreakBulkInputs({
    packPrice: 50,
    tabletsInPack: 10,
    stripsInPack: 12,
    stripPrice: 10,
    tabletPrice: 2,
    packCost: 20,
  });
  assert.equal(moreStrips.valid, false);
  assert.match(moreStrips.error, /cannot be more/i);

  // Rejects negative packCost and >2 decimal places
  const negCost = validateBreakBulkInputs({
    packPrice: 50,
    tabletsInPack: 100,
    stripsInPack: 10,
    stripPrice: 10,
    tabletPrice: 1,
    packCost: -5,
  });
  assert.equal(negCost.valid, false);

  const extraDecimals = validateBreakBulkInputs({
    packPrice: 50,
    tabletsInPack: 100,
    stripsInPack: 10,
    stripPrice: 10.125,
    tabletPrice: 1,
    packCost: 30,
  });
  assert.equal(extraDecimals.valid, false);
  assert.match(extraDecimals.error, /2 decimal places/i);
});

// ============================================================================
// 2. DB-authoritative config resolver & legacy localStorage detection
// ============================================================================

test('2. getBreakBulkConfigForMedicine uses DB fields and getLegacyLocalBreakBulkConfig detects legacy entries without deleting them', () => {
  globalThis.localStorage = createMemoryLocalStorage();

  // DB-enabled valid medicine
  const cfg = getBreakBulkConfigForMedicine({
    id: 'm1',
    break_bulk: true,
    units_per_pack: 100,
    tablets_per_strip: 10,
    pack_price: 80,
    strip_price: 10,
    tablet_price: 1.5,
    selling_price: 1.5,
  });
  assert.deepEqual(cfg, {
    packPrice: 80,
    tabletsInPack: 100,
    stripsInPack: 10,
    tabletsPerStrip: 10,
    stripPrice: 10,
    tabletPrice: 1.5,
  });

  // Invalid ratio (25 % 12 !== 0) returns null
  assert.equal(
    getBreakBulkConfigForMedicine({
      id: 'm2',
      break_bulk: true,
      units_per_pack: 25,
      tablets_per_strip: 12,
      pack_price: 50,
      strip_price: 30,
      tablet_price: 3,
      selling_price: 3,
    }),
    null
  );

  // Legacy localStorage entry is detected without making DB resolver treat it as enabled
  saveBreakBulkConfig('m-legacy', {
    packPrice: 60,
    tabletsInPack: 60,
    stripsInPack: 6,
    tabletsPerStrip: 10,
    stripPrice: 12.5,
    tabletPrice: 1.5,
  });
  assert.equal(
    getBreakBulkConfigForMedicine({
      id: 'm-legacy',
      break_bulk: false,
      selling_price: 1.5,
    }),
    null
  );
  const legacy = getLegacyLocalBreakBulkConfig('m-legacy');
  assert.equal(legacy?.tabletsInPack, 60);
  // Still preserved until user saves
  assert.equal(getLegacyLocalBreakBulkConfig('m-legacy')?.packPrice, 60);
});

// ============================================================================
// 3. configureMedicineBreakBulk (local cost sync + Supabase RPC)
// ============================================================================

test('3. configureMedicineBreakBulk computes tablet cost, syncs open batches only, and refuses silent conversion of ordinary cost_price', async () => {
  setupBreakBulkLocalFixture();
  const store = await loadStore('local');

  // Refuses silent conversion of ordinary medicine (cost_price = 9 > 0) when packCost is omitted
  await assert.rejects(
    () =>
      store.configureMedicineBreakBulk({
        medicineId: 'med-ord-1',
        breakBulk: true,
        unitsPerPack: 100,
        tabletsPerStrip: 10,
        packPrice: 80,
        stripPrice: 10,
        tabletPrice: 1.5,
        packCost: null,
      }),
    /Pack Cost Price/i
  );

  // Editing Pack Cost Price on an already Break-Bulk medicine updates default cost_price
  // for future purchases ONLY — existing open & depleted batch acquisition costs are preserved!
  await store.configureMedicineBreakBulk({
    medicineId: 'med-bb-1',
    breakBulk: true,
    unitsPerPack: 100,
    tabletsPerStrip: 10,
    packPrice: 90,
    stripPrice: 11.5,
    tabletPrice: 1.5,
    packCost: 60,
  });

  const dbAfter = readLocalDb();
  const med = dbAfter.medicines.find((m) => m.id === 'med-bb-1');
  const openBatch = dbAfter.medicine_batches.find((b) => b.id === 'batch-bb-open');
  const depletedBatch = dbAfter.medicine_batches.find((b) => b.id === 'batch-bb-depleted');

  assert.equal(med.cost_price, 0.6); // 60 / 100 default for future restocks
  assert.equal(med.pack_price, 90);
  assert.equal(med.strip_price, 11.5);
  // Existing open batch acquisition cost (0.50) and depleted batch cost (0.35) MUST remain preserved!
  assert.equal(openBatch.unit_cost, 0.5);
  assert.equal(openBatch.selling_price, 1.5);
  assert.equal(depletedBatch.unit_cost, 0.35);
  assert.equal(depletedBatch.selling_price, 1.2);

  // M3: Disabling break-bulk while 120 open tablets remain is BLOCKED
  await assert.rejects(
    () =>
      store.configureMedicineBreakBulk({
        medicineId: 'med-bb-1',
        breakBulk: false,
      }),
    /Cannot disable Break-Bulk while 120 tablet\(s\) remain/i
  );
  assert.equal(
    readLocalDb().medicines.find((m) => m.id === 'med-bb-1').break_bulk,
    true
  );
});

test('4. configureMedicineBreakBulk calls exact 8-arg Supabase RPC and surfaces actionable error when V2.03.03 is not yet applied', async () => {
  const store = await loadStore('supabase');
  mockState.rpcHandler = async (name) => {
    if (name === 'configure_medicine_break_bulk') {
      return {
        data: {
          id: 'med-1',
          break_bulk: true,
          units_per_pack: 100,
          tablets_per_strip: 10,
          pack_price: 80,
          strip_price: 10,
          tablet_price: 1.5,
          cost_price: 0.5,
          selling_price: 1.5,
        },
        error: null,
      };
    }
    return { data: null, error: null };
  };

  await store.configureMedicineBreakBulk({
    medicineId: 'med-1',
    breakBulk: true,
    unitsPerPack: 100,
    tabletsPerStrip: 10,
    packPrice: 80,
    stripPrice: 10,
    tabletPrice: 1.5,
    packCost: 50,
  });

  assert.equal(mockState.rpcCalls.length, 1);
  assert.equal(mockState.rpcCalls[0].name, 'configure_medicine_break_bulk');
  assert.deepEqual(Object.keys(mockState.rpcCalls[0].params).sort(), [
    'p_break_bulk',
    'p_medicine_id',
    'p_pack_cost',
    'p_pack_price',
    'p_strip_price',
    'p_tablet_price',
    'p_tablets_per_strip',
    'p_units_per_pack',
  ]);
  assert.equal(mockState.rpcCalls[0].params.p_pack_cost, 50);

  // Missing RPC error maps to clear V2.03.03 guidance
  mockState.rpcHandler = async () => ({
    data: null,
    error: {
      code: 'PGRST202',
      message: 'Could not find the function public.configure_medicine_break_bulk in the schema cache',
    },
  });
  await assert.rejects(
    () =>
      store.configureMedicineBreakBulk({
        medicineId: 'med-1',
        breakBulk: true,
        unitsPerPack: 100,
        tabletsPerStrip: 10,
        packPrice: 80,
        stripPrice: 10,
        tabletPrice: 1.5,
        packCost: 50,
      }),
    /V2\.03\.03/i
  );
});

// ============================================================================
// 5. Supabase Strip/Pack Checkout Activation, Default RPC Payload & Kill-Switch
// ============================================================================

test('5. Supabase Strip/Pack checkout is ENABLED by default, sends exact V2.03.03 RPC payloads, and preserves kill-switch and unconfigured-medicine guards', async () => {
  const store = await loadStore('supabase');
  assert.equal(store.SUPABASE_BREAK_BULK_CHECKOUT_ENABLED, true);

  const med = {
    id: 'med-bb-1',
    name: 'Lonart DS',
    generic_name: 'Artemether + Lumefantrine',
    brand: 'Bliss',
    category: 'Antimalarial',
    strength: '80/480mg',
    selling_price: 1.5,
    cost_price: 0.5,
    stock_quantity: 200,
    batch_number: 'BN-1',
    expiry_date: '2028-12-31',
    supplier_id: null,
    supplier_name: '',
    requires_prescription: false,
    break_bulk: true,
    units_per_pack: 100,
    tablets_per_strip: 10,
    pack_price: 80,
    strip_price: 10,
    tablet_price: 1.5,
    created_at: '2026-12-01T00:00:00Z',
  };

  let activeMockSale = {
    saleId: 'sale-bb-supa-strip',
    receiptNumber: 'PM-20261231-STRP',
    unitType: 'strip',
    unitsDeducted: 10,
    unitPrice: 10,
    totalAmount: 10,
    totalProfit: 5,
    costTotal: 5,
  };

  mockState.rpcHandler = async (name) => {
    if (name === 'complete_sale') {
      return {
        data: activeMockSale.saleId,
        error: null,
      };
    }
    return { data: null, error: null };
  };
  mockState.tableHandler = async (ctx) => {
    const mockSaleItems = [
      {
        id: `si-${activeMockSale.unitType}`,
        sale_id: activeMockSale.saleId,
        medicine_id: 'med-bb-1',
        medicine_name: 'Lonart DS',
        generic_name: 'Artemether + Lumefantrine',
        strength: '80/480mg',
        batch_number: 'BN-1',
        expiry_date: '2028-12-31',
        batch_id: 'batch-1',
        dosage_instruction: '1 tab 2x daily',
        quantity: 1,
        unit_type: activeMockSale.unitType,
        units_deducted: activeMockSale.unitsDeducted,
        unit_price: activeMockSale.unitPrice,
        unit_cost: activeMockSale.costTotal,
        cost_total: activeMockSale.costTotal,
        line_total: activeMockSale.totalAmount,
        requires_prescription: false,
      },
    ];
    if (ctx.table === 'sales') {
      return {
        data: {
          id: activeMockSale.saleId,
          receipt_number: activeMockSale.receiptNumber,
          patient_id: null,
          patient_name: 'Walk-in Customer',
          doctor_name: '',
          payment_method: 'Cash',
          is_credit: false,
          credit_paid: activeMockSale.totalAmount,
          total_amount: activeMockSale.totalAmount,
          total_profit: activeMockSale.totalProfit,
          items_count: 1,
          status: 'completed',
          void_reason: '',
          voided_at: null,
          created_at: '2026-12-31T12:00:00Z',
        },
        error: null,
      };
    }
    if (ctx.table === 'sale_items') {
      return { data: mockSaleItems, error: null };
    }
    return { data: null, error: null };
  };

  // 1) Strip checkout WITHOUT any override calls complete_sale with exact 8-arg payload
  const stripSale = await store.completeSale({
    cart: [
      {
        medicine: med,
        quantity: 1,
        dosage_instruction: '1 tab 2x daily',
        sell_unit: 'strip',
        unit_label: '1 Strip (10)',
        unit_price: 10,
        tablets_per_unit: 10,
      },
    ],
    patientId: null,
    patientName: 'Walk-in Customer',
    doctorName: '',
    paymentMethod: 'Cash',
    amountPaid: 10,
    idempotencyKey: 'sale_bb_strip_default_1',
  });

  assert.equal(mockState.rpcCalls.length, 1);
  assert.equal(mockState.rpcCalls[0].name, 'complete_sale');
  assert.deepEqual(Object.keys(mockState.rpcCalls[0].params).sort(), [
    'p_amount_paid',
    'p_doctor_name',
    'p_idempotency_key',
    'p_items',
    'p_patient_id',
    'p_patient_name',
    'p_payment_method',
    'p_receipt_number',
  ]);
  assert.equal(mockState.rpcCalls[0].params.p_amount_paid, 10);
  assert.equal(mockState.rpcCalls[0].params.p_items[0].medicine_id, 'med-bb-1');
  assert.equal(mockState.rpcCalls[0].params.p_items[0].quantity, 1);
  assert.equal(mockState.rpcCalls[0].params.p_items[0].unit_type, 'strip');
  assert.equal(mockState.rpcCalls[0].params.p_items[0].dosage_instruction, '1 tab 2x daily');
  assert.equal(stripSale.items[0].unit_type, 'strip');
  assert.equal(stripSale.items[0].units_deducted, 10);

  // 2) Pack checkout WITHOUT any override calls complete_sale with exact 8-arg payload
  activeMockSale = {
    saleId: 'sale-bb-supa-pack',
    receiptNumber: 'PM-20261231-PACK',
    unitType: 'pack',
    unitsDeducted: 100,
    unitPrice: 80,
    totalAmount: 80,
    totalProfit: 30,
    costTotal: 50,
  };

  const packSale = await store.completeSale({
    cart: [
      {
        medicine: med,
        quantity: 1,
        dosage_instruction: 'Complete course',
        sell_unit: 'pack',
        unit_label: '1 Pack (100)',
        unit_price: 80,
        tablets_per_unit: 100,
      },
    ],
    patientId: null,
    patientName: 'Walk-in Customer',
    doctorName: '',
    paymentMethod: 'Cash',
    amountPaid: 80,
    idempotencyKey: 'sale_bb_pack_default_1',
  });

  assert.equal(mockState.rpcCalls.length, 2);
  assert.equal(mockState.rpcCalls[1].name, 'complete_sale');
  assert.deepEqual(Object.keys(mockState.rpcCalls[1].params).sort(), [
    'p_amount_paid',
    'p_doctor_name',
    'p_idempotency_key',
    'p_items',
    'p_patient_id',
    'p_patient_name',
    'p_payment_method',
    'p_receipt_number',
  ]);
  assert.equal(mockState.rpcCalls[1].params.p_amount_paid, 80);
  assert.equal(mockState.rpcCalls[1].params.p_items[0].medicine_id, 'med-bb-1');
  assert.equal(mockState.rpcCalls[1].params.p_items[0].quantity, 1);
  assert.equal(mockState.rpcCalls[1].params.p_items[0].unit_type, 'pack');
  assert.equal(packSale.items[0].unit_type, 'pack');
  assert.equal(packSale.items[0].units_deducted, 100);

  // 3) Explicit kill-switch override { allowSupabaseBreakBulk: false } still blocks BEFORE any RPC call
  for (const unit of ['strip', 'pack']) {
    await assert.rejects(
      () =>
        store.completeSale(
          {
            cart: [
              {
                medicine: med,
                quantity: 1,
                dosage_instruction: '',
                sell_unit: unit,
                unit_price: unit === 'pack' ? 80 : 10,
                tablets_per_unit: unit === 'pack' ? 100 : 10,
              },
            ],
            patientId: null,
            patientName: 'Walk-in Customer',
            doctorName: '',
            paymentMethod: 'Cash',
            amountPaid: unit === 'pack' ? 80 : 10,
          },
          { allowSupabaseBreakBulk: false }
        ),
      (err) => err instanceof Error && err.message === store.STRIP_PACK_MIGRATION_GUARD_MESSAGE
    );
  }
  assert.equal(mockState.rpcCalls.length, 2);

  // 4) Unconfigured medicines (break_bulk: false in DB) remain blocked BEFORE any RPC call
  for (const unit of ['strip', 'pack']) {
    await assert.rejects(
      () =>
        store.completeSale({
          cart: [
            {
              medicine: { ...med, break_bulk: false },
              quantity: 1,
              dosage_instruction: '',
              sell_unit: unit,
              unit_price: unit === 'pack' ? 80 : 10,
              tablets_per_unit: unit === 'pack' ? 100 : 10,
            },
          ],
          patientId: null,
          patientName: 'Walk-in Customer',
          doctorName: '',
          paymentMethod: 'Cash',
          amountPaid: unit === 'pack' ? 80 : 10,
        }),
      new RegExp(`not configured for ${unit} selling`, 'i')
    );
  }
  assert.equal(mockState.rpcCalls.length, 2);
});

// ============================================================================
// 6. Full-Flow Tablet, Strip, Pack, Mixed-Unit Checkout & Exact Payment Rules
// ============================================================================

test('6. Local checkout handles Tablet, Strip, Pack, Mixed-Unit carts, profit calculation, and exact payment validation', async () => {
  const { medBreakBulk } = setupBreakBulkLocalFixture();
  const store = await loadStore('local');

  // Mixed-unit cart: 1 Pack (100t @ 80) + 1 Strip (10t @ 10) + 2 Tablets (2t @ 1.50) = 112t, GH₵ 93.00
  const mixedCart = [
    {
      medicine: medBreakBulk,
      quantity: 1,
      dosage_instruction: '',
      sell_unit: 'pack',
      unit_price: 80,
      tablets_per_unit: 100,
    },
    {
      medicine: medBreakBulk,
      quantity: 1,
      dosage_instruction: '',
      sell_unit: 'strip',
      unit_price: 10,
      tablets_per_unit: 10,
    },
    {
      medicine: medBreakBulk,
      quantity: 2,
      dosage_instruction: '',
      sell_unit: 'tablet',
      unit_price: 1.5,
      tablets_per_unit: 1,
    },
  ];

  // Underpayment rejected (GH₵ 90 vs GH₵ 93)
  await assert.rejects(
    () =>
      store.completeSale({
        cart: mixedCart,
        patientId: null,
        patientName: 'Walk-in Customer',
        doctorName: '',
        paymentMethod: 'Cash',
        amountPaid: 90,
      }),
    /Underpayment|Exact amount required/i
  );

  // Overpayment rejected (GH₵ 100 vs GH₵ 93)
  await assert.rejects(
    () =>
      store.completeSale({
        cart: mixedCart,
        patientId: null,
        patientName: 'Walk-in Customer',
        doctorName: '',
        paymentMethod: 'MTN MoMo',
        amountPaid: 100,
      }),
    /Overpayment|Exact amount required/i
  );

  // Zero stock mutated on failed attempts
  assert.equal(
    readLocalDb().medicines.find((m) => m.id === 'med-bb-1').stock_quantity,
    120
  );

  // Exact payment succeeds!
  const sale = await store.completeSale({
    cart: mixedCart,
    patientId: 'pat-1',
    patientName: 'Kwame Mensah',
    doctorName: '',
    paymentMethod: 'Credit',
    amountPaid: 40,
    idempotencyKey: 'sale_mixed_1',
  });

  assert.equal(sale.total_amount, 93);
  assert.equal(sale.credit_paid, 40);
  // Cost = 112 tablets * 0.50 = 56.00; Profit = 93.00 - 56.00 = 37.00
  assert.equal(sale.total_profit, 37);
  assert.equal(sale.items.length, 3);
  assert.deepEqual(
    sale.items.map((i) => ({
      unit_type: i.unit_type,
      quantity: i.quantity,
      units_deducted: i.units_deducted,
      line_total: i.line_total,
    })),
    [
      { unit_type: 'pack', quantity: 1, units_deducted: 100, line_total: 80 },
      { unit_type: 'strip', quantity: 1, units_deducted: 10, line_total: 10 },
      { unit_type: 'tablet', quantity: 2, units_deducted: 2, line_total: 3 },
    ]
  );

  const dbAfter = readLocalDb();
  assert.equal(
    dbAfter.medicines.find((m) => m.id === 'med-bb-1').stock_quantity,
    8 // 120 - 112
  );
  assert.equal(
    dbAfter.medicine_batches.find((b) => b.id === 'batch-bb-open').quantity_remaining,
    8
  );
  assert.equal(
    dbAfter.patients.find((p) => p.id === 'pat-1').amount_owed,
    53 // 93 - 40
  );
});

// ============================================================================
// 7. Insufficient Stock Across Combined Mixed-Unit Cart Lines
// ============================================================================

test('7. Combined mixed-unit insufficient stock rejects checkout atomically without deducting stock', async () => {
  const { medBreakBulk } = setupBreakBulkLocalFixture({
    medBreakBulk: { stock_quantity: 105 },
    medicine_batches: [
      {
        id: 'batch-105',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-bb-1',
        batch_number: 'BN-105',
        expiry_date: '2028-06-30',
        quantity_received: 105,
        quantity_remaining: 105,
        unit_cost: 0.5,
        selling_price: 1.5,
        supplier_id: null,
        supplier_name: '',
        is_opening_balance: true,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
    ],
  });
  const store = await loadStore('local');

  // 1 Pack (100t) + 1 Strip (10t) = 110t requested, only 105t available
  await assert.rejects(
    () =>
      store.completeSale({
        cart: [
          {
            medicine: medBreakBulk,
            quantity: 1,
            dosage_instruction: '',
            sell_unit: 'pack',
            unit_price: 80,
            tablets_per_unit: 100,
          },
          {
            medicine: medBreakBulk,
            quantity: 1,
            dosage_instruction: '',
            sell_unit: 'strip',
            unit_price: 10,
            tablets_per_unit: 10,
          },
        ],
        patientId: null,
        patientName: 'Walk-in Customer',
        doctorName: '',
        paymentMethod: 'Cash',
        amountPaid: 90,
      }),
    /Only 105 left in stock|Not enough stock/i
  );

  const dbAfter = readLocalDb();
  assert.equal(dbAfter.sales.length, 0);
  assert.equal(dbAfter.medicines.find((m) => m.id === 'med-bb-1').stock_quantity, 105);
  assert.equal(dbAfter.medicine_batches[0].quantity_remaining, 105);
});

// ============================================================================
// 8. Multi-Batch FEFO Cross-Batch Split (Single Strip Across 2 Batches) + Void
// ============================================================================

test('8. FEFO splits a single Strip across 2 batches with pesewa-exact line totals, exact cost/profit, and exact void restoration', async () => {
  const { medBreakBulk } = setupBreakBulkLocalFixture({
    medBreakBulk: {
      stock_quantity: 24,
      strip_price: 12.01, // Intentionally non-divisible by 10 to prove zero penny drift
    },
    medicine_batches: [
      {
        id: 'batch-fefo-early',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-bb-1',
        batch_number: 'BN-EARLY',
        expiry_date: '2027-06-01',
        quantity_received: 10,
        quantity_remaining: 4,
        unit_cost: 0.4,
        selling_price: 1.5,
        supplier_id: null,
        supplier_name: '',
        is_opening_balance: false,
        created_at: '2026-11-01T00:00:00Z',
        updated_at: '2026-11-01T00:00:00Z',
      },
      {
        id: 'batch-fefo-late',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-bb-1',
        batch_number: 'BN-LATE',
        expiry_date: '2028-06-01',
        quantity_received: 20,
        quantity_remaining: 20,
        unit_cost: 0.5,
        selling_price: 1.5,
        supplier_id: null,
        supplier_name: '',
        is_opening_balance: false,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
    ],
  });

  const store = await loadStore('local');
  const sale = await store.completeSale({
    cart: [
      {
        medicine: medBreakBulk,
        quantity: 1,
        dosage_instruction: '1 tab 2x daily',
        sell_unit: 'strip',
        unit_price: 12.01,
        tablets_per_unit: 10,
      },
    ],
    patientId: 'pat-1',
    patientName: 'Kwame Mensah',
    doctorName: '',
    paymentMethod: 'Credit',
    amountPaid: 2.01,
    idempotencyKey: 'sale_fefo_split_1',
  });

  // Two split sale_items referencing exact batches
  assert.equal(sale.items.length, 2);
  assert.equal(sale.items[0].batch_id, 'batch-fefo-early');
  assert.equal(sale.items[0].units_deducted, 4);
  assert.equal(sale.items[0].unit_type, 'tablet');
  assert.equal(sale.items[1].batch_id, 'batch-fefo-late');
  assert.equal(sale.items[1].units_deducted, 6);
  assert.equal(sale.items[1].unit_type, 'tablet');

  // Zero penny drift: SUM(line_total) === 12.01
  const sumLines =
    Math.round(
      sale.items.reduce((s, i) => s + i.line_total, 0) * 100
    ) / 100;
  assert.equal(sumLines, 12.01);
  assert.equal(sale.total_amount, 12.01);

  // Exact cost = 4 * 0.40 + 6 * 0.50 = 1.60 + 3.00 = 4.60; profit = 12.01 - 4.60 = 7.41
  assert.equal(sale.total_profit, 7.41);

  const dbAfterSale = readLocalDb();
  assert.equal(
    dbAfterSale.medicine_batches.find((b) => b.id === 'batch-fefo-early').quantity_remaining,
    0
  );
  assert.equal(
    dbAfterSale.medicine_batches.find((b) => b.id === 'batch-fefo-late').quantity_remaining,
    14
  );
  assert.equal(
    dbAfterSale.medicines.find((m) => m.id === 'med-bb-1').stock_quantity,
    14
  );
  assert.equal(
    dbAfterSale.patients.find((p) => p.id === 'pat-1').amount_owed,
    10
  );

  const saleMovements = dbAfterSale.stock_movements.filter(
    (m) => m.movement_type === 'sale'
  );
  assert.equal(saleMovements.length, 2);
  assert.equal(
    saleMovements.find((m) => m.batch_id === 'batch-fefo-early')?.quantity_changed,
    -4
  );
  assert.equal(
    saleMovements.find((m) => m.batch_id === 'batch-fefo-late')?.quantity_changed,
    -6
  );

  // Void restores exact quantities to exact batches and reverses credit!
  await store.voidSale(sale.id, 'Customer returned strip');
  const dbAfterVoid = readLocalDb();
  assert.equal(
    dbAfterVoid.medicine_batches.find((b) => b.id === 'batch-fefo-early').quantity_remaining,
    4
  );
  assert.equal(
    dbAfterVoid.medicine_batches.find((b) => b.id === 'batch-fefo-late').quantity_remaining,
    20
  );
  assert.equal(
    dbAfterVoid.medicines.find((m) => m.id === 'med-bb-1').stock_quantity,
    24
  );
  assert.equal(
    dbAfterVoid.patients.find((p) => p.id === 'pat-1').amount_owed,
    0
  );
  const voidMovements = dbAfterVoid.stock_movements.filter(
    (m) => m.movement_type === 'sale_void'
  );
  assert.equal(voidMovements.length, 2);
  assert.equal(
    voidMovements.find((m) => m.batch_id === 'batch-fefo-early')?.quantity_changed,
    4
  );
  assert.equal(
    voidMovements.find((m) => m.batch_id === 'batch-fefo-late')?.quantity_changed,
    6
  );
});

// ============================================================================
// 9. Historical Void Compatibility (unit_type='item', qty=4, legacy units_deducted=1, batch_id=null)
// ============================================================================

test('9. Voiding a historical pre-V2.03.03 item sale with legacy units_deducted=1 and NULL batch_id restores full quantity (4, NOT 1)', async () => {
  setupBreakBulkLocalFixture({
    sales: [
      {
        id: 'sale-hist-1',
        receipt_number: 'PM-20261201-HIST',
        patient_id: null,
        patient_name: 'Walk-in Customer',
        doctor_name: '',
        payment_method: 'Cash',
        is_credit: false,
        credit_paid: 60,
        total_amount: 60,
        total_profit: 24,
        items_count: 4,
        status: 'completed',
        void_reason: '',
        voided_at: null,
        created_at: '2026-12-01T10:00:00Z',
        items: [
          {
            id: 'si-hist-1',
            sale_id: 'sale-hist-1',
            medicine_id: 'med-ord-1',
            medicine_name: 'Paracetamol Syrup',
            generic_name: 'Paracetamol',
            strength: '100ml',
            batch_number: 'BN-SYR-1',
            expiry_date: '2028-09-01',
            batch_id: null,
            dosage_instruction: '',
            quantity: 4,
            unit_type: 'item',
            units_deducted: 1, // Legacy default on pre-V2.03.03 production rows!
            unit_price: 15,
            unit_cost: 9,
            line_total: 60,
            requires_prescription: false,
          },
        ],
      },
    ],
  });

  const store = await loadStore('local');
  await store.voidSale('sale-hist-1', 'Historical correction');

  const dbAfter = readLocalDb();
  const med = dbAfter.medicines.find((m) => m.id === 'med-ord-1');
  const batch = dbAfter.medicine_batches.find((b) => b.id === 'batch-ord-1');
  const voidMov = dbAfter.stock_movements.find((m) => m.movement_type === 'sale_void');

  assert.equal(med.stock_quantity, 14); // 10 + 4 (NOT 10 + 1!)
  assert.equal(batch.quantity_remaining, 14);
  assert.equal(voidMov.quantity_changed, 4);
  assert.equal(voidMov.batch_id, null); // Preserves NULL batch_id for historical row
});

// ============================================================================
// 10. Receipt, WhatsApp, and Sales History Formatting
// ============================================================================

test('10. Receipts, WhatsApp text, and Sales History clearly display Tablet/Strip/Pack units while keeping ordinary item rows unchanged', () => {
  const profile = {
    id: 'p1',
    pharmacy_name: 'PharmaMate Test',
    pharmacist_name: 'Dr. Test',
    license_number: 'LIC-99',
    phone: '0244123456',
    location: 'Accra',
    currency: 'GH¢',
  };

  const sale = {
    id: 'sale-fmt-1',
    receipt_number: 'PM-20261230-FMT1',
    patient_id: null,
    patient_name: 'Ama Serwaa',
    doctor_name: '',
    payment_method: 'Cash',
    is_credit: false,
    credit_paid: 50,
    total_amount: 50,
    total_profit: 20,
    items_count: 4,
    status: 'completed',
    void_reason: '',
    voided_at: null,
    created_at: new Date(2026, 11, 30, 11, 0, 0).toISOString(),
    items: [
      {
        id: 'si-ord',
        sale_id: 'sale-fmt-1',
        medicine_id: 'med-ord-1',
        medicine_name: 'Paracetamol Syrup',
        generic_name: 'Paracetamol',
        strength: '100ml',
        batch_number: 'BN-1',
        expiry_date: '2028-01-01',
        batch_id: 'b1',
        dosage_instruction: '',
        quantity: 2,
        unit_type: 'item',
        units_deducted: 1, // legacy default
        unit_price: 15,
        unit_cost: 9,
        line_total: 30,
        requires_prescription: false,
      },
      {
        id: 'si-strip',
        sale_id: 'sale-fmt-1',
        medicine_id: 'med-bb-1',
        medicine_name: 'Lonart DS',
        generic_name: 'Artemether',
        strength: '80/480mg',
        batch_number: 'BN-2',
        expiry_date: '2028-06-01',
        batch_id: 'b2',
        dosage_instruction: '',
        quantity: 2,
        unit_type: 'strip',
        units_deducted: 20,
        unit_price: 10,
        unit_cost: 0.5,
        line_total: 20,
        requires_prescription: false,
      },
    ],
  };

  assert.equal(formatSaleItemQuantitySummary(sale.items[0]), '2 units');
  assert.equal(
    formatSaleItemQuantitySummary(sale.items[1]),
    '2 strips (20 tablets)'
  );

  const wa = buildReceiptWhatsAppText(sale, profile);
  // Ordinary item stays unchanged
  assert.ok(wa.includes('Qty: 2 x GH¢ 15.00 = GH¢ 30.00'));
  assert.ok(!wa.includes('Qty: 2 x GH¢ 15.00 = GH¢ 30.00 ('));
  // Strip item clearly shows unit and tablets deducted
  assert.ok(wa.includes('Qty: 2 strips x GH¢ 10.00 = GH¢ 20.00 (20 tablets)'));

  const txSummary = buildTransactionMedicineSummary(sale);
  assert.equal(txSummary.items[0].unitSummary, '2 units');
  assert.equal(txSummary.items[1].unitSummary, '2 strips (20 tablets)');

  const daily = buildDailyMedicineSummary([sale], '2026-12-30');
  const lonartRow = daily.rows.find((r) => r.medicineId === 'med-bb-1');
  const syrupRow = daily.rows.find((r) => r.medicineId === 'med-ord-1');
  // Strip row aggregates base tablets deducted (20), ordinary item uses quantity (2, NOT legacy units_deducted=1)
  assert.equal(lonartRow.quantitySold, 20);
  assert.equal(syrupRow.quantitySold, 2);
});

// ============================================================================
// 11. Static SQL Audit of supabase/V2_03_03_break_bulk_support.sql
// ============================================================================

test('11. V2_03_03_break_bulk_support.sql passes static safety, signature, privilege, and rollback checks', () => {
  const normalized = sqlV20303.replace(/\r\n/g, '\n');

  // Single transaction wrapper with no executable SQL after COMMIT
  assert.match(normalized, /^\s*begin;\s*$/m);
  const commitMatches = [...normalized.matchAll(/^\s*commit;\s*$/gm)];
  assert.equal(commitMatches.length, 1);
  const afterCommit = normalized
    .slice(commitMatches[0].index + commitMatches[0][0].length)
    .replace(/--.*$/gm, '')
    .trim();
  assert.equal(afterCommit, '');

  // Idempotent additive columns and checks, zero blind DROP CONSTRAINT
  assert.match(normalized, /add column if not exists break_bulk/i);
  assert.match(normalized, /add column if not exists units_per_pack/i);
  assert.match(normalized, /add column if not exists tablets_per_strip/i);
  assert.match(normalized, /add column if not exists pack_price/i);
  assert.match(normalized, /add column if not exists strip_price/i);
  assert.match(normalized, /add column if not exists tablet_price/i);
  assert.match(normalized, /add column if not exists unit_type/i);
  assert.match(normalized, /add column if not exists units_deducted/i);
  assert.doesNotMatch(normalized, /\bdrop\s+constraint\b/i);
  assert.doesNotMatch(normalized, /\bdrop\s+table\b/i);
  assert.doesNotMatch(normalized, /\btruncate\b/i);

  // Whole-number strip conversion constraint (units_per_pack % tablets_per_strip = 0)
  assert.match(normalized, /units_per_pack\s*%\s*tablets_per_strip\s*=\s*0/i);

  // Preserved RPC signatures & new configure_medicine_break_bulk RPC
  assert.match(normalized, /create or replace function public\.configure_medicine_break_bulk\(/i);
  assert.match(normalized, /create or replace function public\.complete_sale\(/i);
  assert.match(normalized, /create or replace function public\.void_sale\(/i);
  assert.match(normalized, /security definer/i);
  assert.match(normalized, /set search_path = public, pg_temp/i);

  // Uses existing V2.03.01 helpers: private.batch_apply_delta + 15-arg private.insert_stock_movement
  assert.match(normalized, /private\.batch_apply_delta\(/i);
  assert.match(normalized, /private\.insert_stock_movement\(/i);

  // Historical-safe void restoration formula
  assert.match(
    normalized,
    /case\s+when\s+v_item\.unit_type\s+in\s*\('strip',\s*'pack'\)\s+then\s+v_item\.units_deducted\s+else\s+v_item\.quantity\s+end/i
  );

  // Privilege & zero-drift post-migration guards
  assert.match(normalized, /has_table_privilege\('authenticated',\s*'public\.medicines',\s*'INSERT'\)/i);
  assert.match(normalized, /has_column_privilege\('anon',\s*'public\.medicines',\s*v_prot_col,\s*'UPDATE'\)/i);
  assert.match(normalized, /has_column_privilege\('authenticated',\s*'public\.medicines',\s*v_prot_col,\s*'UPDATE'\)/i);
  assert.match(normalized, /'break_bulk'/i);
  assert.match(normalized, /'stock_quantity'/i);
  assert.match(normalized, /stock drift vs medicine_batches/i);
});

// ============================================================================
// 12. H1 — Atomic Break-Bulk Creation & Safe RPC-First Update Sequence
// ============================================================================

test('12. H1: addBreakBulkMedicine uses single 18-arg RPC with zero fallback, validates before local writes, and updateMedicine omits price/cost when requested', async () => {
  // Supabase mode: calls exact 18-arg create_medicine_with_break_bulk RPC
  const supaStore = await loadStore('supabase');
  mockState.rpcHandler = async (name) => {
    if (name === 'create_medicine_with_break_bulk') {
      return {
        data: {
          id: 'med-new-bb-1',
          name: 'Coartem',
          generic_name: 'Artemether + Lumefantrine',
          brand: 'Novartis',
          category: 'Antimalarial',
          strength: '20/120mg',
          selling_price: 2,
          cost_price: 0.75,
          stock_quantity: 240,
          batch_number: 'BN-COA-1',
          expiry_date: '2028-12-31',
          supplier_id: null,
          supplier_name: '',
          requires_prescription: false,
          break_bulk: true,
          units_per_pack: 24,
          tablets_per_strip: 6,
          pack_price: 36,
          strip_price: 10,
          tablet_price: 2,
          created_at: '2026-12-30T12:00:00Z',
        },
        error: null,
      };
    }
    return { data: null, error: null };
  };

  const created = await supaStore.addBreakBulkMedicine(
    {
      name: 'Coartem',
      generic_name: 'Artemether + Lumefantrine',
      brand: 'Novartis',
      category: 'Antimalarial',
      strength: '20/120mg',
      stock_quantity: 240,
      batch_number: 'BN-COA-1',
      expiry_date: '2028-12-31',
      supplier_id: null,
      supplier_name: '',
      requires_prescription: false,
      unitsPerPack: 24,
      tabletsPerStrip: 6,
      packPrice: 36,
      stripPrice: 10,
      tabletPrice: 2,
      packCost: 18,
    },
    'create_med_bb_test_1'
  );

  assert.equal(created.break_bulk, true);
  assert.equal(created.cost_price, 0.75);
  assert.equal(mockState.rpcCalls.length, 1);
  assert.equal(mockState.rpcCalls[0].name, 'create_medicine_with_break_bulk');
  assert.equal(Object.keys(mockState.rpcCalls[0].params).length, 18);
  assert.equal(mockState.fromCalls.length, 0);

  // Missing RPC throws actionable V2.03.03 error with ZERO fallback to create_medicine_with_opening_stock or direct INSERT
  mockState.rpcCalls = [];
  mockState.fromCalls = [];
  mockState.rpcHandler = async () => ({
    data: null,
    error: {
      code: 'PGRST202',
      message: 'Could not find the function public.create_medicine_with_break_bulk in the schema cache',
    },
  });
  await assert.rejects(
    () =>
      supaStore.addBreakBulkMedicine(
        {
          name: 'Coartem',
          generic_name: 'Artemether',
          brand: 'Novartis',
          category: 'Antimalarial',
          strength: '20/120mg',
          stock_quantity: 240,
          batch_number: 'BN-COA-2',
          expiry_date: '2028-12-31',
          supplier_id: null,
          supplier_name: '',
          requires_prescription: false,
          unitsPerPack: 24,
          tabletsPerStrip: 6,
          packPrice: 36,
          stripPrice: 10,
          tabletPrice: 2,
          packCost: 18,
        },
        'create_med_bb_test_2'
      ),
    /V2\.03\.03.*No medicine was saved/i
  );
  assert.equal(mockState.rpcCalls.length, 1);
  assert.equal(mockState.fromCalls.length, 0);

  // updateMedicine with omitPriceAndCost excludes selling_price and cost_price
  mockState.fromCalls = [];
  mockState.tableHandler = async () => ({
    data: {
      id: 'med-new-bb-1',
      name: 'Coartem Updated',
      generic_name: 'Artemether',
      brand: 'Novartis',
      category: 'Antimalarial',
      strength: '20/120mg',
      selling_price: 2,
      cost_price: 0.75,
      stock_quantity: 240,
      batch_number: 'BN-COA-1',
      expiry_date: '2028-12-31',
      supplier_id: null,
      supplier_name: '',
      requires_prescription: false,
      break_bulk: true,
      created_at: '2026-12-30T12:00:00Z',
    },
    error: null,
  });
  await supaStore.updateMedicine(
    'med-new-bb-1',
    {
      name: 'Coartem Updated',
      generic_name: 'Artemether',
      brand: 'Novartis',
      category: 'Antimalarial',
      strength: '20/120mg',
      selling_price: 999,
      cost_price: 888,
      stock_quantity: 240,
      batch_number: 'BN-COA-1',
      expiry_date: '2028-12-31',
      supplier_id: null,
      supplier_name: '',
      requires_prescription: false,
    },
    { lockBatchFields: true, omitPriceAndCost: true }
  );
  const updateCall = mockState.fromCalls.find((c) => c.op === 'update');
  assert.ok(updateCall);
  assert.equal('selling_price' in updateCall.payload, false);
  assert.equal('cost_price' in updateCall.payload, false);
  assert.equal('batch_number' in updateCall.payload, false);
  assert.equal('stock_quantity' in updateCall.payload, false);

  // Local mode: invalid Break-Bulk ratio rejects BEFORE creating any medicine/batch row
  setupBreakBulkLocalFixture();
  const localStore = await loadStore('local');
  const countBefore = readLocalDb().medicines.length;
  await assert.rejects(
    () =>
      localStore.addBreakBulkMedicine({
        name: 'Bad Ratio Med',
        generic_name: 'Test',
        brand: '',
        category: 'Tablets',
        strength: '500mg',
        stock_quantity: 25,
        batch_number: 'BN-BAD',
        expiry_date: '2028-12-31',
        supplier_id: null,
        supplier_name: '',
        requires_prescription: false,
        unitsPerPack: 25,
        tabletsPerStrip: 12,
        packPrice: 50,
        stripPrice: 30,
        tabletPrice: 3,
        packCost: 30,
      }),
    /divide evenly/i
  );
  assert.equal(readLocalDb().medicines.length, countBefore);

  // InventoryPage uses addBreakBulkMedicine for new Break-Bulk & single atomic updateMedicineWithBreakBulk for edits
  const invSrc = fs.readFileSync(
    path.join(repoRoot, 'src', 'pages', 'InventoryPage.tsx'),
    'utf8'
  );
  assert.match(invSrc, /saved\s*=\s*await\s+addBreakBulkMedicine\(/);
  assert.match(invSrc, /saved\s*=\s*await\s+updateMedicineWithBreakBulk\(/);
  assert.doesNotMatch(invSrc, /configureMedicineBreakBulk\(/);
});

// ============================================================================
// 13. H2 — Preserve Distinct Historical Purchase Costs Across Open Batches
// ============================================================================

test('13. H2: editing Break-Bulk metadata with packCost=null preserves distinct unit_cost across two open batches; explicit packCost updates open batches only', async () => {
  setupBreakBulkLocalFixture({
    medBreakBulk: {
      stock_quantity: 130,
      cost_price: 0.5,
      strip_price: 10,
    },
    medicine_batches: [
      {
        id: 'batch-open-older',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-bb-1',
        batch_number: 'BN-OPEN-1',
        expiry_date: '2027-08-01',
        quantity_received: 50,
        quantity_remaining: 30,
        unit_cost: 0.4,
        selling_price: 1.5,
        supplier_id: null,
        supplier_name: '',
        is_opening_balance: false,
        created_at: '2026-11-01T00:00:00Z',
        updated_at: '2026-11-01T00:00:00Z',
      },
      {
        id: 'batch-open-newer',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-bb-1',
        batch_number: 'BN-OPEN-2',
        expiry_date: '2028-08-01',
        quantity_received: 100,
        quantity_remaining: 100,
        unit_cost: 0.5,
        selling_price: 1.5,
        supplier_id: null,
        supplier_name: '',
        is_opening_balance: false,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
      {
        id: 'batch-depleted-hist',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-bb-1',
        batch_number: 'BN-HIST-0',
        expiry_date: '2027-01-01',
        quantity_received: 40,
        quantity_remaining: 0,
        unit_cost: 0.35,
        selling_price: 1.2,
        supplier_id: null,
        supplier_name: '',
        is_opening_balance: true,
        created_at: '2026-09-01T00:00:00Z',
        updated_at: '2026-10-01T00:00:00Z',
      },
    ],
  });

  const store = await loadStore('local');

  // 1) Change strip_price & tablet_price with packCost = null (user did not change Pack Cost)
  await store.configureMedicineBreakBulk({
    medicineId: 'med-bb-1',
    breakBulk: true,
    unitsPerPack: 100,
    tabletsPerStrip: 10,
    packPrice: 85,
    stripPrice: 11.5,
    tabletPrice: 1.75,
    packCost: null,
  });

  const dbAfterMetadataEdit = readLocalDb();
  const bOlder = dbAfterMetadataEdit.medicine_batches.find((b) => b.id === 'batch-open-older');
  const bNewer = dbAfterMetadataEdit.medicine_batches.find((b) => b.id === 'batch-open-newer');
  const bDepleted = dbAfterMetadataEdit.medicine_batches.find((b) => b.id === 'batch-depleted-hist');

  // Distinct purchase costs MUST remain intact on BOTH open batches AND depleted batch!
  assert.equal(bOlder.unit_cost, 0.4);
  assert.equal(bNewer.unit_cost, 0.5);
  assert.equal(bDepleted.unit_cost, 0.35);
  // Open batches updated selling_price; depleted batch untouched
  assert.equal(bOlder.selling_price, 1.75);
  assert.equal(bNewer.selling_price, 1.75);
  assert.equal(bDepleted.selling_price, 1.2);

  // 2) Issue 2: Explicitly editing Pack Cost Price updates ONLY medicines.cost_price
  //    (reference/default cost for future purchases); NEITHER open batch nor depleted
  //    batch loses its actual acquisition cost!
  await store.configureMedicineBreakBulk({
    medicineId: 'med-bb-1',
    breakBulk: true,
    unitsPerPack: 100,
    tabletsPerStrip: 10,
    packPrice: 85,
    stripPrice: 11.5,
    tabletPrice: 1.75,
    packCost: 65,
  });

  const dbAfterExplicitCost = readLocalDb();
  assert.equal(
    dbAfterExplicitCost.medicines.find((m) => m.id === 'med-bb-1').cost_price,
    0.65
  );
  assert.equal(
    dbAfterExplicitCost.medicine_batches.find((b) => b.id === 'batch-open-older').unit_cost,
    0.4
  );
  assert.equal(
    dbAfterExplicitCost.medicine_batches.find((b) => b.id === 'batch-open-newer').unit_cost,
    0.5
  );
  assert.equal(
    dbAfterExplicitCost.medicine_batches.find((b) => b.id === 'batch-depleted-hist').unit_cost,
    0.35
  );

  // 3) Verify FEFO profit calculation still uses each batch's actual acquisition cost
  //    (30t @ 0.40 = 12.00 + 10t @ 0.50 = 5.00 => cost 17.00, NOT 40 * 0.65 = 26.00!)
  const saleAcrossBoth = await store.completeSale({
    cart: [
      {
        medicine: dbAfterExplicitCost.medicines.find((m) => m.id === 'med-bb-1'),
        quantity: 4,
        dosage_instruction: '',
        sell_unit: 'strip',
        unit_price: 11.5,
        tablets_per_unit: 10,
      },
    ],
    patientId: null,
    patientName: 'Walk-in Customer',
    doctorName: '',
    paymentMethod: 'Cash',
    amountPaid: 46,
  });
  assert.equal(saleAcrossBoth.total_amount, 46);
  // 46.00 - (30*0.40 + 10*0.50) = 46.00 - 17.00 = 29.00
  assert.equal(saleAcrossBoth.total_profit, 29);
});

// ============================================================================
// 14. M1 — Extreme Cumulative-Target Rounding, Multi-Strip/Multi-Pack Splits,
//          Customer items_count, & Clear Split-Receipt Display
// ============================================================================

test('14. M1: cumulative-target rounding prevents negative slices, counts customer cart quantities once, and formats split receipt rows clearly', async () => {
  // Extreme rounding case: GH¢ 0.02 strip of 7 tablets across 4 batches [2t, 2t, 2t, 1t]
  const { medBreakBulk: medExtreme } = setupBreakBulkLocalFixture({
    medBreakBulk: {
      stock_quantity: 7,
      units_per_pack: 7,
      tablets_per_strip: 7,
      pack_price: 0.02,
      strip_price: 0.02,
      tablet_price: 0.01,
      cost_price: 0,
    },
    medicine_batches: [
      { id: 'bx-1', user_id: 'local-pharmacist-1', medicine_id: 'med-bb-1', batch_number: 'B1', expiry_date: '2027-01-01', quantity_received: 2, quantity_remaining: 2, unit_cost: 0, selling_price: 0.01, supplier_id: null, supplier_name: '', is_opening_balance: false, created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z' },
      { id: 'bx-2', user_id: 'local-pharmacist-1', medicine_id: 'med-bb-1', batch_number: 'B2', expiry_date: '2027-02-01', quantity_received: 2, quantity_remaining: 2, unit_cost: 0, selling_price: 0.01, supplier_id: null, supplier_name: '', is_opening_balance: false, created_at: '2026-10-02T00:00:00Z', updated_at: '2026-10-02T00:00:00Z' },
      { id: 'bx-3', user_id: 'local-pharmacist-1', medicine_id: 'med-bb-1', batch_number: 'B3', expiry_date: '2027-03-01', quantity_received: 2, quantity_remaining: 2, unit_cost: 0, selling_price: 0.01, supplier_id: null, supplier_name: '', is_opening_balance: false, created_at: '2026-10-03T00:00:00Z', updated_at: '2026-10-03T00:00:00Z' },
      { id: 'bx-4', user_id: 'local-pharmacist-1', medicine_id: 'med-bb-1', batch_number: 'B4', expiry_date: '2027-04-01', quantity_received: 1, quantity_remaining: 1, unit_cost: 0, selling_price: 0.01, supplier_id: null, supplier_name: '', is_opening_balance: false, created_at: '2026-10-04T00:00:00Z', updated_at: '2026-10-04T00:00:00Z' },
    ],
  });

  const store1 = await loadStore('local');
  const extremeSale = await store1.completeSale({
    cart: [
      {
        medicine: medExtreme,
        quantity: 1,
        dosage_instruction: '',
        sell_unit: 'strip',
        unit_price: 0.02,
        tablets_per_unit: 7,
      },
    ],
    patientId: null,
    patientName: 'Walk-in Customer',
    doctorName: '',
    paymentMethod: 'Cash',
    amountPaid: 0.02,
  });

  assert.equal(extremeSale.items.length, 4);
  for (const slice of extremeSale.items) {
    assert.ok(slice.line_total >= 0, `Expected non-negative slice, got ${slice.line_total}`);
  }
  assert.equal(
    Math.round(extremeSale.items.reduce((s, i) => s + i.line_total, 0) * 100) / 100,
    0.02
  );
  assert.equal(extremeSale.items_count, 1);

  // Multi-strip (2 strips = 20t @ 12.01) across 3 batches [10t, 4t, 6t] + Multi-pack (2 packs = 200t @ 80) across [130t, 70t]
  const { medBreakBulk: medMulti } = setupBreakBulkLocalFixture({
    medBreakBulk: {
      stock_quantity: 220,
      strip_price: 12.01,
      pack_price: 80,
    },
    medicine_batches: [
      { id: 'bm-1', user_id: 'local-pharmacist-1', medicine_id: 'med-bb-1', batch_number: 'BM1', expiry_date: '2027-01-01', quantity_received: 10, quantity_remaining: 10, unit_cost: 0.4, selling_price: 1.5, supplier_id: null, supplier_name: '', is_opening_balance: false, created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z' },
      { id: 'bm-2', user_id: 'local-pharmacist-1', medicine_id: 'med-bb-1', batch_number: 'BM2', expiry_date: '2027-02-01', quantity_received: 4, quantity_remaining: 4, unit_cost: 0.45, selling_price: 1.5, supplier_id: null, supplier_name: '', is_opening_balance: false, created_at: '2026-10-02T00:00:00Z', updated_at: '2026-10-02T00:00:00Z' },
      { id: 'bm-3', user_id: 'local-pharmacist-1', medicine_id: 'med-bb-1', batch_number: 'BM3', expiry_date: '2027-03-01', quantity_received: 136, quantity_remaining: 136, unit_cost: 0.5, selling_price: 1.5, supplier_id: null, supplier_name: '', is_opening_balance: false, created_at: '2026-10-03T00:00:00Z', updated_at: '2026-10-03T00:00:00Z' },
      { id: 'bm-4', user_id: 'local-pharmacist-1', medicine_id: 'med-bb-1', batch_number: 'BM4', expiry_date: '2027-04-01', quantity_received: 70, quantity_remaining: 70, unit_cost: 0.55, selling_price: 1.5, supplier_id: null, supplier_name: '', is_opening_balance: false, created_at: '2026-10-04T00:00:00Z', updated_at: '2026-10-04T00:00:00Z' },
    ],
  });

  const store2 = await loadStore('local');
  const multiSale = await store2.completeSale({
    cart: [
      {
        medicine: medMulti,
        quantity: 2,
        dosage_instruction: '',
        sell_unit: 'strip',
        unit_price: 12.01,
        tablets_per_unit: 10,
      },
      {
        medicine: medMulti,
        quantity: 2,
        dosage_instruction: '',
        sell_unit: 'pack',
        unit_price: 80,
        tablets_per_unit: 100,
      },
    ],
    patientId: null,
    patientName: 'Walk-in Customer',
    doctorName: '',
    paymentMethod: 'Cash',
    amountPaid: 184.02,
  });

  // Customer bought 2 strips + 2 packs = 4 units (NOT 11 + 200!)
  assert.equal(multiSale.items_count, 4);
  assert.equal(multiSale.total_amount, 184.02);
  assert.equal(
    multiSale.items.reduce((s, i) => s + (i.units_deducted ?? 0), 0),
    220
  );
  assert.equal(
    Math.round(multiSale.items.reduce((s, i) => s + i.line_total, 0) * 100) / 100,
    184.02
  );

  // Mid-unit split WhatsApp formatting avoids misleading "6 tablets x GH¢ 1.20 = GH¢ 7.21"
  const waText = buildReceiptWhatsAppText(multiSale, {
    id: 'p1',
    pharmacy_name: 'Test Pharmacy',
    pharmacist_name: 'Dr. Test',
    license_number: 'LIC-1',
    phone: '0240000000',
    location: 'Accra',
    currency: 'GH¢',
  });
  assert.ok(waText.includes('6 tablets (split batch portion) = GH¢ 7.21'));
  assert.ok(!waText.includes('6 tablets x GH¢ 1.20 = GH¢ 7.21'));
});

// ============================================================================
// 15. M2 — SQL Security Hardening Verification
// ============================================================================

test('15. M2: V2_03_03 SQL revokes direct break-bulk UPDATE (incl. pack_cost), extends protect_medicine_stock_quantity trigger, checks anon+authenticated for 13 cols, and joins user_id in drift check', () => {
  const normalized = sqlV20303.replace(/\r\n/g, '\n');

  // Explicit column-level REVOKE UPDATE on all 7 break-bulk columns (including pack_cost)
  assert.match(
    normalized,
    /revoke\s+update\s*\(\s*break_bulk,\s*units_per_pack,\s*tablets_per_strip,\s*pack_price,\s*strip_price,\s*tablet_price,\s*pack_cost\s*\)\s+on\s+table\s+public\.medicines\s+from\s+public,\s*anon,\s*authenticated/i
  );

  // Extended BEFORE UPDATE trigger protects break-bulk (incl. pack_cost) AND archival columns
  assert.match(normalized, /create or replace function private\.protect_medicine_stock_quantity\(\)/i);
  assert.match(normalized, /new\.break_bulk is distinct from old\.break_bulk/i);
  assert.match(normalized, /new\.pack_cost is distinct from old\.pack_cost/i);
  assert.match(normalized, /new\.is_archived is distinct from old\.is_archived/i);
  assert.match(
    normalized,
    /revoke execute on function private\.protect_medicine_stock_quantity\(\)\s+from public, anon, authenticated/i
  );

  // §5 A checks 8-arg adjust_medicine_stock, 18-arg create_medicine_with_break_bulk & 21-arg update_medicine_with_break_bulk
  assert.match(normalized, /\('adjust_medicine_stock',\s*8\)/i);
  assert.match(normalized, /\('create_medicine_with_break_bulk',\s*18\)/i);
  assert.match(normalized, /\('update_medicine_with_break_bulk',\s*21\)/i);
  // Issue 2 SQL checks: never overwrites existing Break-Bulk batch costs & rejects multi-cost conversion
  assert.match(normalized, /v_convert_open_batch_costs\s*:=\s*false/i);
  assert.match(normalized, /v_distinct_open_costs\s*>\s*1/i);

  // §5 C checks all 13 protected columns for BOTH anon and authenticated
  for (const col of [
    'stock_quantity',
    'batch_number',
    'expiry_date',
    'is_archived',
    'archived_at',
    'archived_reason',
    'break_bulk',
    'units_per_pack',
    'tablets_per_strip',
    'pack_price',
    'strip_price',
    'tablet_price',
    'pack_cost',
  ]) {
    assert.ok(normalized.includes(`'${col}'`), `Missing protected column check for ${col}`);
  }

  // §5 E stock drift joins on both medicine_id AND user_id
  assert.match(normalized, /b\.medicine_id\s*=\s*m\.id\s+and\s+b\.user_id\s*=\s*m\.user_id/i);
});

// ============================================================================
// 16. M3 — Safe Disabling of Break-Bulk (With & Without Open Stock)
// ============================================================================

test('16. M3: disabling Break-Bulk is blocked while open tablet stock > 0 and succeeds cleanly once stock is 0 while preserving historical batches', async () => {
  setupBreakBulkLocalFixture({
    medBreakBulk: { stock_quantity: 10 },
    medicine_batches: [
      {
        id: 'batch-open-10',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-bb-1',
        batch_number: 'BN-10',
        expiry_date: '2028-06-30',
        quantity_received: 10,
        quantity_remaining: 10,
        unit_cost: 0.5,
        selling_price: 1.5,
        supplier_id: null,
        supplier_name: '',
        is_opening_balance: true,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
    ],
  });

  const store = await loadStore('local');

  // Blocked while 10 tablets remain in open stock
  await assert.rejects(
    () =>
      store.configureMedicineBreakBulk({
        medicineId: 'med-bb-1',
        breakBulk: false,
      }),
    /Cannot disable Break-Bulk while 10 tablet\(s\) remain/i
  );

  // Reconcile/sell remaining 10 tablets down to 0
  await store.completeSale({
    cart: [
      {
        medicine: readLocalDb().medicines.find((m) => m.id === 'med-bb-1'),
        quantity: 1,
        dosage_instruction: '',
        sell_unit: 'strip',
        unit_price: 10,
        tablets_per_unit: 10,
      },
    ],
    patientId: null,
    patientName: 'Walk-in Customer',
    doctorName: '',
    paymentMethod: 'Cash',
    amountPaid: 10,
  });
  assert.equal(readLocalDb().medicines.find((m) => m.id === 'med-bb-1').stock_quantity, 0);

  // Now disabling Break-Bulk succeeds cleanly and preserves depleted batch history!
  const disabled = await store.configureMedicineBreakBulk({
    medicineId: 'med-bb-1',
    breakBulk: false,
  });
  assert.equal(disabled.break_bulk, false);
  assert.equal(disabled.units_per_pack, null);
  assert.equal(disabled.tablets_per_strip, null);
  assert.equal(disabled.pack_price, null);
  assert.equal(disabled.strip_price, null);
  assert.equal(disabled.tablet_price, null);

  const histBatch = readLocalDb().medicine_batches.find((b) => b.id === 'batch-open-10');
  assert.equal(histBatch.quantity_remaining, 0);
  assert.equal(histBatch.unit_cost, 0.5);
  assert.equal(histBatch.selling_price, 1.5);
});

// ============================================================================
// 17. L1 — Consistent GH¢ Currency Formatting
// ============================================================================

test('17. L1: formatShortGHS uses the standard GH¢ currency convention consistently', () => {
  assert.equal(formatShortGHS(10), 'GH¢10');
  assert.equal(formatShortGHS(12.5), 'GH¢12.50');
  assert.equal(formatShortGHS(NaN), 'GH¢0');
});

// ============================================================================
// 18. Issue 1 — Atomic Existing-Medicine Break-Bulk Update / Conversion
//     (Single 21-arg RPC + Rollback Simulation at Every Stage)
// ============================================================================

test('18. Issue 1: updateMedicineWithBreakBulk executes in one 21-arg RPC and rolls back 100% on failure at config, metadata, or stock stages', async () => {
  // Supabase mode: single 21-arg RPC call with zero fallback
  const supaStore = await loadStore('supabase');
  mockState.rpcHandler = async (name) => {
    if (name === 'update_medicine_with_break_bulk') {
      return {
        data: {
          id: 'med-ord-1',
          name: 'Amoxicillin Caps',
          generic_name: 'Amoxicillin',
          brand: 'Ernest',
          category: 'Antibiotic',
          strength: '500mg',
          selling_price: 1.5,
          cost_price: 0.5,
          stock_quantity: 500,
          batch_number: 'BN-AMX-1',
          expiry_date: '2028-09-01',
          supplier_id: null,
          supplier_name: '',
          requires_prescription: true,
          break_bulk: true,
          units_per_pack: 100,
          tablets_per_strip: 10,
          pack_price: 80,
          strip_price: 10,
          tablet_price: 1.5,
          created_at: '2026-12-01T00:00:00Z',
        },
        error: null,
      };
    }
    return { data: null, error: null };
  };

  const rpcUpdated = await supaStore.updateMedicineWithBreakBulk({
    medicineId: 'med-ord-1',
    name: 'Amoxicillin Caps',
    generic_name: 'Amoxicillin',
    brand: 'Ernest',
    category: 'Antibiotic',
    strength: '500mg',
    supplier_id: null,
    supplier_name: '',
    requires_prescription: true,
    breakBulk: true,
    unitsPerPack: 100,
    tabletsPerStrip: 10,
    packPrice: 80,
    stripPrice: 10,
    tabletPrice: 1.5,
    packCost: 50,
    targetStockQuantity: 500,
    stockAdjustmentReason: 'Initial Break-Bulk conversion',
    idempotencyKey: 'edit_med_atomic_1',
  });

  assert.equal(rpcUpdated.break_bulk, true);
  assert.equal(rpcUpdated.stock_quantity, 500);
  assert.equal(mockState.rpcCalls.length, 1);
  assert.equal(mockState.rpcCalls[0].name, 'update_medicine_with_break_bulk');
  assert.equal(Object.keys(mockState.rpcCalls[0].params).length, 21);
  assert.equal(mockState.fromCalls.length, 0);

  // Missing RPC throws clear V2.03.03 error with ZERO fallback
  mockState.rpcCalls = [];
  mockState.fromCalls = [];
  mockState.rpcHandler = async () => ({
    data: null,
    error: {
      code: 'PGRST202',
      message: 'Could not find the function public.update_medicine_with_break_bulk in the schema cache',
    },
  });
  await assert.rejects(
    () =>
      supaStore.updateMedicineWithBreakBulk({
        medicineId: 'med-ord-1',
        name: 'Amoxicillin Caps',
        generic_name: 'Amoxicillin',
        brand: 'Ernest',
        category: 'Antibiotic',
        strength: '500mg',
        supplier_id: null,
        supplier_name: '',
        requires_prescription: true,
        breakBulk: true,
        unitsPerPack: 100,
        tabletsPerStrip: 10,
        packPrice: 80,
        stripPrice: 10,
        tabletPrice: 1.5,
        packCost: 50,
      }),
    /V2\.03\.03.*No changes were saved/i
  );
  assert.equal(mockState.rpcCalls.length, 1);
  assert.equal(mockState.fromCalls.length, 0);

  // Local mode: simulate failures at Stage 1 (config), Stage 2 (metadata), AND Stage 3 (stock)
  setupBreakBulkLocalFixture({
    medOrdinary: {
      id: 'med-conv-1',
      name: 'Ibuprofen Pack',
      generic_name: 'Ibuprofen',
      category: 'Painkiller',
      selling_price: 80,
      cost_price: 50,
      stock_quantity: 5,
      break_bulk: false,
    },
    medicine_batches: [
      {
        id: 'batch-conv-open',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-conv-1',
        batch_number: 'BN-IBU-1',
        expiry_date: '2028-10-01',
        quantity_received: 5,
        quantity_remaining: 5,
        unit_cost: 50,
        selling_price: 80,
        supplier_id: null,
        supplier_name: '',
        is_opening_balance: true,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
      {
        id: 'batch-conv-depleted',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-conv-1',
        batch_number: 'BN-IBU-0',
        expiry_date: '2027-01-01',
        quantity_received: 3,
        quantity_remaining: 0,
        unit_cost: 42,
        selling_price: 75,
        supplier_id: null,
        supplier_name: '',
        is_opening_balance: false,
        created_at: '2026-09-01T00:00:00Z',
        updated_at: '2026-10-01T00:00:00Z',
      },
    ],
  });

  const localStore = await loadStore('local');
  const snapshotBefore = JSON.stringify(readLocalDb());

  const validConversionInput = {
    medicineId: 'med-conv-1',
    name: 'Ibuprofen 400mg',
    generic_name: 'Ibuprofen',
    brand: 'Kinapharma',
    category: 'Painkiller',
    strength: '400mg',
    supplier_id: null,
    supplier_name: '',
    requires_prescription: false,
    breakBulk: true,
    unitsPerPack: 100,
    tabletsPerStrip: 10,
    packPrice: 80,
    stripPrice: 10,
    tabletPrice: 1.5,
    packCost: 50,
    targetStockQuantity: 500,
    stockAdjustmentReason: 'Convert 5 packs to 500 tablets',
    idempotencyKey: 'conv_ibu_1',
  };

  for (const stage of ['config', 'metadata', 'stock']) {
    await assert.rejects(
      () =>
        localStore.updateMedicineWithBreakBulk(validConversionInput, {
          simulateFailureAtStage: stage,
        }),
      new RegExp(`Simulated failure`, 'i')
    );
    // ZERO partial changes survived!
    assert.equal(JSON.stringify(readLocalDb()), snapshotBefore);
  }

  // Real Stage 2 failure (non-existent supplier_id) also rolls back Stage 1 completely
  await assert.rejects(
    () =>
      localStore.updateMedicineWithBreakBulk({
        ...validConversionInput,
        supplier_id: 'supplier-does-not-exist',
      }),
    /Selected supplier not found/i
  );
  assert.equal(JSON.stringify(readLocalDb()), snapshotBefore);

  // Successful atomic conversion updates metadata, break_bulk, open batch cost, and stock together
  // WITHOUT duplicating opening stock or touching depleted batch history!
  const converted = await localStore.updateMedicineWithBreakBulk(validConversionInput);
  assert.equal(converted.name, 'Ibuprofen 400mg');
  assert.equal(converted.break_bulk, true);
  assert.equal(converted.cost_price, 0.5);
  assert.equal(converted.selling_price, 1.5);
  assert.equal(converted.stock_quantity, 500);

  const dbAfter = readLocalDb();
  const medBatches = dbAfter.medicine_batches.filter((b) => b.medicine_id === 'med-conv-1');
  assert.equal(medBatches.length, 2); // No duplicate opening batch created!
  const openBatch = medBatches.find((b) => b.id === 'batch-conv-open');
  const depBatch = medBatches.find((b) => b.id === 'batch-conv-depleted');
  assert.equal(openBatch.quantity_remaining, 500);
  assert.equal(openBatch.unit_cost, 0.5);
  assert.equal(openBatch.selling_price, 1.5);
  // Depleted historical batch remains completely unchanged!
  assert.equal(depBatch.quantity_remaining, 0);
  assert.equal(depBatch.unit_cost, 42);
  assert.equal(depBatch.selling_price, 75);
  // Exact 1 manual_adjustment stock movement recorded (+495)
  const adjMovs = dbAfter.stock_movements.filter((m) => m.medicine_id === 'med-conv-1');
  assert.equal(adjMovs.length, 1);
  assert.equal(adjMovs[0].movement_type, 'manual_adjustment');
  assert.equal(adjMovs[0].quantity_changed, 495);
});

// ============================================================================
// 19. Issue 2 — Initial Conversion Cost Basis Safety (Known vs Ambiguous/Missing)
// ============================================================================

test('19. Issue 2: initial Ordinary -> Break-Bulk conversion succeeds with known cost basis and rejects missing, zero, mismatched, or multi-cost open batches', async () => {
  // Case A: Ambiguous multi-cost open batches (Batch 1 @ 40, Batch 2 @ 55) -> REJECT
  setupBreakBulkLocalFixture({
    medOrdinary: {
      id: 'med-ambig-1',
      name: 'Cetirizine',
      generic_name: 'Cetirizine',
      category: 'Tablets',
      selling_price: 70,
      cost_price: 55,
      stock_quantity: 8,
      break_bulk: false,
    },
    medicine_batches: [
      { id: 'ba-1', user_id: 'local-pharmacist-1', medicine_id: 'med-ambig-1', batch_number: 'B1', expiry_date: '2027-06-01', quantity_received: 5, quantity_remaining: 3, unit_cost: 40, selling_price: 70, supplier_id: null, supplier_name: '', is_opening_balance: false, created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z' },
      { id: 'ba-2', user_id: 'local-pharmacist-1', medicine_id: 'med-ambig-1', batch_number: 'B2', expiry_date: '2028-06-01', quantity_received: 5, quantity_remaining: 5, unit_cost: 55, selling_price: 70, supplier_id: null, supplier_name: '', is_opening_balance: false, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' },
    ],
  });
  const storeA = await loadStore('local');
  const snapA = JSON.stringify(readLocalDb());
  await assert.rejects(
    () =>
      storeA.configureMedicineBreakBulk({
        medicineId: 'med-ambig-1',
        breakBulk: true,
        unitsPerPack: 100,
        tabletsPerStrip: 10,
        packPrice: 80,
        stripPrice: 10,
        tabletPrice: 1.5,
        packCost: 55,
      }),
    /different acquisition costs/i
  );
  assert.equal(JSON.stringify(readLocalDb()), snapA);

  // Case B: Mismatched cost basis (open batch unit_cost = 45, entered packCost = 50) -> REJECT
  setupBreakBulkLocalFixture({
    medOrdinary: {
      id: 'med-mismatch-1',
      name: 'Cetirizine',
      generic_name: 'Cetirizine',
      category: 'Tablets',
      selling_price: 70,
      cost_price: 45,
      stock_quantity: 5,
      break_bulk: false,
    },
    medicine_batches: [
      { id: 'bm-open', user_id: 'local-pharmacist-1', medicine_id: 'med-mismatch-1', batch_number: 'B1', expiry_date: '2028-06-01', quantity_received: 5, quantity_remaining: 5, unit_cost: 45, selling_price: 70, supplier_id: null, supplier_name: '', is_opening_balance: true, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' },
    ],
  });
  const storeB = await loadStore('local');
  const snapB = JSON.stringify(readLocalDb());
  await assert.rejects(
    () =>
      storeB.configureMedicineBreakBulk({
        medicineId: 'med-mismatch-1',
        breakBulk: true,
        unitsPerPack: 100,
        tabletsPerStrip: 10,
        packPrice: 80,
        stripPrice: 10,
        tabletPrice: 1.5,
        packCost: 50,
      }),
    /does not match the entered Pack Cost Price/i
  );
  assert.equal(JSON.stringify(readLocalDb()), snapB);

  // Case C: Missing recorded open batch acquisition cost (unit_cost = 0 while open stock > 0) -> REJECT
  setupBreakBulkLocalFixture({
    medOrdinary: {
      id: 'med-zero-cost-1',
      name: 'Cetirizine',
      generic_name: 'Cetirizine',
      category: 'Tablets',
      selling_price: 70,
      cost_price: 0,
      stock_quantity: 5,
      break_bulk: false,
    },
    medicine_batches: [
      { id: 'bz-open', user_id: 'local-pharmacist-1', medicine_id: 'med-zero-cost-1', batch_number: 'B1', expiry_date: '2028-06-01', quantity_received: 5, quantity_remaining: 5, unit_cost: 0, selling_price: 70, supplier_id: null, supplier_name: '', is_opening_balance: true, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' },
    ],
  });
  const storeC = await loadStore('local');
  const snapC = JSON.stringify(readLocalDb());
  await assert.rejects(
    () =>
      storeC.configureMedicineBreakBulk({
        medicineId: 'med-zero-cost-1',
        breakBulk: true,
        unitsPerPack: 100,
        tabletsPerStrip: 10,
        packPrice: 80,
        stripPrice: 10,
        tabletPrice: 1.5,
        packCost: 50,
      }),
    /no recorded acquisition cost/i
  );
  assert.equal(JSON.stringify(readLocalDb()), snapC);

  // Case D: Known unambiguous cost basis (open batch unit_cost = 45, packCost = 45) -> SUCCEED
  //         while depleted historical batch (unit_cost = 38) remains completely untouched!
  setupBreakBulkLocalFixture({
    medOrdinary: {
      id: 'med-known-1',
      name: 'Cetirizine',
      generic_name: 'Cetirizine',
      category: 'Tablets',
      selling_price: 70,
      cost_price: 45,
      stock_quantity: 5,
      break_bulk: false,
    },
    medicine_batches: [
      { id: 'bk-open', user_id: 'local-pharmacist-1', medicine_id: 'med-known-1', batch_number: 'B2', expiry_date: '2028-06-01', quantity_received: 5, quantity_remaining: 5, unit_cost: 45, selling_price: 70, supplier_id: null, supplier_name: '', is_opening_balance: false, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' },
      { id: 'bk-depleted', user_id: 'local-pharmacist-1', medicine_id: 'med-known-1', batch_number: 'B1', expiry_date: '2027-01-01', quantity_received: 4, quantity_remaining: 0, unit_cost: 38, selling_price: 65, supplier_id: null, supplier_name: '', is_opening_balance: true, created_at: '2026-09-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z' },
    ],
  });
  const storeD = await loadStore('local');
  const ok = await storeD.configureMedicineBreakBulk({
    medicineId: 'med-known-1',
    breakBulk: true,
    unitsPerPack: 100,
    tabletsPerStrip: 10,
    packPrice: 80,
    stripPrice: 10,
    tabletPrice: 1.5,
    packCost: 45,
  });
  assert.equal(ok.break_bulk, true);
  assert.equal(ok.cost_price, 0.45);
  const dbD = readLocalDb();
  assert.equal(dbD.medicine_batches.find((b) => b.id === 'bk-open').unit_cost, 0.45);
  assert.equal(dbD.medicine_batches.find((b) => b.id === 'bk-open').selling_price, 1.5);
  assert.equal(dbD.medicine_batches.find((b) => b.id === 'bk-depleted').unit_cost, 38);
  assert.equal(dbD.medicine_batches.find((b) => b.id === 'bk-depleted').selling_price, 65);
});

// ============================================================================
// 20. Financial Integrity — GH¢ 10.00 / 30 Tablets Exact Acquisition Cost
//     (30 Single Tablets, 3 Strips, 1 Pack, AND Void + Re-Sell)
// ============================================================================

test('20. Financial Integrity: GH¢ 10.00 pack of 30 tablets preserves exact GH¢ 10.00 acquisition cost across 30 single-tablet sales, 3 strip sales, 1 pack sale, and void/resell', async () => {
  const createTenForThirty = async (store) =>
    store.addBreakBulkMedicine({
      name: 'Zincovit 30s',
      generic_name: 'Multivitamin',
      brand: 'Apex',
      category: 'Vitamins',
      strength: '30 tabs',
      stock_quantity: 30,
      batch_number: 'BN-ZINC-30',
      expiry_date: '2028-12-31',
      supplier_id: null,
      supplier_name: '',
      requires_prescription: false,
      unitsPerPack: 30,
      tabletsPerStrip: 10,
      packPrice: 18,
      stripPrice: 6.5,
      tabletPrice: 0.8,
      packCost: 10,
    });

  // Subcase A: 30 separate 1-tablet sales (0.80 each = GH¢ 24.00 revenue, exact GH¢ 10.00 COGS, GH¢ 14.00 profit)
  setupBreakBulkLocalFixture();
  const storeA = await loadStore('local');
  const medA = await createTenForThirty(storeA);
  assert.equal(medA.pack_cost, 10);
  assert.equal(medA.cost_price, 0.33); // display summary remains numeric(12, 2)

  let sumCogsA = 0;
  let sumProfitA = 0;
  let sumRevA = 0;
  for (let i = 0; i < 30; i++) {
    const currentMed = readLocalDb().medicines.find((m) => m.id === medA.id);
    const sale = await storeA.completeSale({
      cart: [
        {
          medicine: currentMed,
          quantity: 1,
          dosage_instruction: '',
          sell_unit: 'tablet',
          unit_price: 0.8,
          tablets_per_unit: 1,
        },
      ],
      patientId: null,
      patientName: 'Walk-in Customer',
      doctorName: '',
      paymentMethod: 'Cash',
      amountPaid: 0.8,
    });
    sumRevA = Math.round((sumRevA + sale.total_amount) * 100) / 100;
    sumProfitA = Math.round((sumProfitA + sale.total_profit) * 100) / 100;
    sumCogsA =
      Math.round(
        (sumCogsA + sale.items.reduce((s, it) => s + (it.cost_total ?? 0), 0)) * 100
      ) / 100;
  }
  assert.equal(sumRevA, 24);
  assert.equal(sumCogsA, 10); // EXACT GH¢ 10.00 — zero 10-pesewa drift!
  assert.equal(sumProfitA, 14);
  const batchA = readLocalDb().medicine_batches.find((b) => b.medicine_id === medA.id);
  assert.equal(batchA.quantity_remaining, 0);
  assert.equal(batchA.cost_remaining, 0);

  // Subcase B: 3 separate 1-strip sales (6.50 each = GH¢ 19.50) + void Strip #2 + re-sell
  setupBreakBulkLocalFixture();
  const storeB = await loadStore('local');
  const medB = await createTenForThirty(storeB);
  const sellStrip = async () =>
    storeB.completeSale({
      cart: [
        {
          medicine: readLocalDb().medicines.find((m) => m.id === medB.id),
          quantity: 1,
          dosage_instruction: '',
          sell_unit: 'strip',
          unit_price: 6.5,
          tablets_per_unit: 10,
        },
      ],
      patientId: null,
      patientName: 'Walk-in Customer',
      doctorName: '',
      paymentMethod: 'Cash',
      amountPaid: 6.5,
    });

  const strip1 = await sellStrip(); // COGS 3.33, rem 6.67
  const strip2 = await sellStrip(); // COGS 3.34, rem 3.33
  assert.equal(strip1.items[0].cost_total, 3.33);
  assert.equal(strip2.items[0].cost_total, 3.34);

  // Void Strip #2 -> restores exact +10 tablets AND exact +3.34 cost_remaining (back to 6.67)
  await storeB.voidSale(strip2.id, 'Customer changed mind');
  const batchAfterVoid = readLocalDb().medicine_batches.find((b) => b.medicine_id === medB.id);
  assert.equal(batchAfterVoid.quantity_remaining, 20);
  assert.equal(batchAfterVoid.cost_remaining, 6.67);

  // Re-sell Strip #2 and Strip #3
  const strip2Redo = await sellStrip(); // COGS 3.34
  const strip3 = await sellStrip(); // COGS 3.33
  const totalCompletedCogsB =
    Math.round(
      (strip1.items[0].cost_total +
        strip2Redo.items[0].cost_total +
        strip3.items[0].cost_total) *
        100
    ) / 100;
  const totalCompletedProfitB =
    Math.round(
      (strip1.total_profit + strip2Redo.total_profit + strip3.total_profit) * 100
    ) / 100;
  assert.equal(totalCompletedCogsB, 10);
  assert.equal(totalCompletedProfitB, 9.5); // 19.50 - 10.00
  assert.equal(
    readLocalDb().medicine_batches.find((b) => b.medicine_id === medB.id).cost_remaining,
    0
  );

  // Subcase C: 1 full pack sale (GH¢ 18.00 revenue, exact GH¢ 10.00 COGS, GH¢ 8.00 profit)
  setupBreakBulkLocalFixture();
  const storeC = await loadStore('local');
  const medC = await createTenForThirty(storeC);
  const packSale = await storeC.completeSale({
    cart: [
      {
        medicine: readLocalDb().medicines.find((m) => m.id === medC.id),
        quantity: 1,
        dosage_instruction: '',
        sell_unit: 'pack',
        unit_price: 18,
        tablets_per_unit: 30,
      },
    ],
    patientId: null,
    patientName: 'Walk-in Customer',
    doctorName: '',
    paymentMethod: 'Cash',
    amountPaid: 18,
  });
  assert.equal(packSale.items[0].cost_total, 10);
  assert.equal(packSale.items[0].unit_cost, 10);
  assert.equal(packSale.total_profit, 8);
});

// ============================================================================
// 21. Financial Integrity — Other Non-Even & Even Cost Divisions
//     (GH¢ 45/100, GH¢ 20/60, GH¢ 45.50/100, GH¢ 15/24)
// ============================================================================

test('21. Financial Integrity: GH¢ 45/100, GH¢ 20/60, GH¢ 45.50/100, and GH¢ 15/24 all preserve 100% exact acquisition cost and profit', async () => {
  const cases = [
    {
      label: 'GH¢ 45.00 / 100 tablets (exact)',
      packCost: 45,
      unitsPerPack: 100,
      tabletsPerStrip: 10,
      sellUnit: 'strip',
      saleQty: 1,
      unitPrice: 6,
      iterations: 10,
      expectedRevenue: 60,
      expectedCogs: 45,
      expectedProfit: 15,
    },
    {
      label: 'GH¢ 20.00 / 60 tablets (60 individual 1-tablet sales)',
      packCost: 20,
      unitsPerPack: 60,
      tabletsPerStrip: 10,
      sellUnit: 'tablet',
      saleQty: 1,
      unitPrice: 0.5,
      iterations: 60,
      expectedRevenue: 30,
      expectedCogs: 20,
      expectedProfit: 10,
    },
    {
      label: 'GH¢ 45.50 / 100 tablets (half-pesewa per tablet, 10 strips)',
      packCost: 45.5,
      unitsPerPack: 100,
      tabletsPerStrip: 10,
      sellUnit: 'strip',
      saleQty: 1,
      unitPrice: 6,
      iterations: 10,
      expectedRevenue: 60,
      expectedCogs: 45.5,
      expectedProfit: 14.5,
    },
    {
      label: 'GH¢ 15.00 / 24 tablets (0.625/tablet, 4 strips of 6)',
      packCost: 15,
      unitsPerPack: 24,
      tabletsPerStrip: 6,
      sellUnit: 'strip',
      saleQty: 1,
      unitPrice: 5,
      iterations: 4,
      expectedRevenue: 20,
      expectedCogs: 15,
      expectedProfit: 5,
    },
  ];

  for (const tc of cases) {
    setupBreakBulkLocalFixture();
    const store = await loadStore('local');
    const med = await store.addBreakBulkMedicine({
      name: tc.label,
      generic_name: 'Generic',
      brand: 'Brand',
      category: 'Tablets',
      strength: '500mg',
      stock_quantity: tc.unitsPerPack,
      batch_number: 'BN-TEST',
      expiry_date: '2028-12-31',
      supplier_id: null,
      supplier_name: '',
      requires_prescription: false,
      unitsPerPack: tc.unitsPerPack,
      tabletsPerStrip: tc.tabletsPerStrip,
      packPrice: tc.expectedRevenue,
      stripPrice: tc.sellUnit === 'strip' ? tc.unitPrice : tc.expectedRevenue / (tc.unitsPerPack / tc.tabletsPerStrip),
      tabletPrice: tc.sellUnit === 'tablet' ? tc.unitPrice : 1,
      packCost: tc.packCost,
    });

    let rev = 0;
    let cogs = 0;
    let profit = 0;
    for (let i = 0; i < tc.iterations; i++) {
      const cur = readLocalDb().medicines.find((m) => m.id === med.id);
      const sale = await store.completeSale({
        cart: [
          {
            medicine: cur,
            quantity: tc.saleQty,
            dosage_instruction: '',
            sell_unit: tc.sellUnit,
            unit_price: tc.unitPrice,
            tablets_per_unit:
              tc.sellUnit === 'strip' ? tc.tabletsPerStrip : 1,
          },
        ],
        patientId: null,
        patientName: 'Walk-in Customer',
        doctorName: '',
        paymentMethod: 'Cash',
        amountPaid: tc.unitPrice * tc.saleQty,
      });
      rev = Math.round((rev + sale.total_amount) * 100) / 100;
      profit = Math.round((profit + sale.total_profit) * 100) / 100;
      cogs =
        Math.round(
          (cogs + sale.items.reduce((s, it) => s + (it.cost_total ?? 0), 0)) * 100
        ) / 100;
    }

    assert.equal(rev, tc.expectedRevenue, `${tc.label}: revenue mismatch`);
    assert.equal(cogs, tc.expectedCogs, `${tc.label}: COGS mismatch`);
    assert.equal(profit, tc.expectedProfit, `${tc.label}: profit mismatch`);
    assert.equal(
      readLocalDb().medicine_batches.find((b) => b.medicine_id === med.id).cost_remaining,
      0,
      `${tc.label}: cost_remaining should reach 0`
    );
  }
});

// ============================================================================
// 22. Financial Integrity — Restocking, Initial Conversion, Multi-Batch FEFO,
//     & SQL Schema Guard Verification
// ============================================================================

test('22. Financial Integrity: restocking, initial conversion, and multi-batch FEFO preserve exact acquisition costs with zero drift', async () => {
  // 1) Create 1 pack (30t @ GH¢ 10.00), restock 2 packs (60t @ GH¢ 20.00) in new batch,
  //    then sell all 90t across mixed FEFO cross-batch sales -> exact GH¢ 30.00 COGS!
  setupBreakBulkLocalFixture();
  const store = await loadStore('local');
  const med = await store.addBreakBulkMedicine({
    name: 'Artemether 30s',
    generic_name: 'Artemether',
    brand: 'Bliss',
    category: 'Tablets',
    strength: '20mg',
    stock_quantity: 30,
    batch_number: 'BN-F1',
    expiry_date: '2027-06-30',
    supplier_id: null,
    supplier_name: '',
    requires_prescription: false,
    unitsPerPack: 30,
    tabletsPerStrip: 10,
    packPrice: 18,
    stripPrice: 6.5,
    tabletPrice: 0.8,
    packCost: 10,
  });

  await store.adjustMedicineStock({
    medicineId: med.id,
    movementType: 'stock_received',
    quantityChange: 60,
    reason: 'Quick Restock',
    notes: '2 packs received',
    newBatchNumber: 'BN-F2',
    newExpiryDate: '2028-06-30',
  });

  const batches = readLocalDb().medicine_batches.filter((b) => b.medicine_id === med.id);
  assert.equal(batches.length, 2);
  assert.equal(batches.find((b) => b.batch_number === 'BN-F1').cost_remaining, 10);
  assert.equal(batches.find((b) => b.batch_number === 'BN-F2').cost_remaining, 20);

  // Cross-batch FEFO sale: 25 tablets from BN-F1, then 1 strip (10t: 5t BN-F1 + 5t BN-F2), then 55t from BN-F2
  const sale1 = await store.completeSale({
    cart: [{ medicine: readLocalDb().medicines.find((m) => m.id === med.id), quantity: 25, dosage_instruction: '', sell_unit: 'tablet', unit_price: 0.8, tablets_per_unit: 1 }],
    patientId: null,
    patientName: 'Walk-in Customer',
    doctorName: '',
    paymentMethod: 'Cash',
    amountPaid: 20,
  });
  const sale2 = await store.completeSale({
    cart: [{ medicine: readLocalDb().medicines.find((m) => m.id === med.id), quantity: 1, dosage_instruction: '', sell_unit: 'strip', unit_price: 6.5, tablets_per_unit: 10 }],
    patientId: null,
    patientName: 'Walk-in Customer',
    doctorName: '',
    paymentMethod: 'Cash',
    amountPaid: 6.5,
  });
  const sale3 = await store.completeSale({
    cart: [{ medicine: readLocalDb().medicines.find((m) => m.id === med.id), quantity: 55, dosage_instruction: '', sell_unit: 'tablet', unit_price: 0.8, tablets_per_unit: 1 }],
    patientId: null,
    patientName: 'Walk-in Customer',
    doctorName: '',
    paymentMethod: 'Cash',
    amountPaid: 44,
  });

  const allCogs =
    Math.round(
      [...sale1.items, ...sale2.items, ...sale3.items].reduce(
        (s, it) => s + (it.cost_total ?? 0),
        0
      ) * 100
    ) / 100;
  const allProfit =
    Math.round((sale1.total_profit + sale2.total_profit + sale3.total_profit) * 100) / 100;
  assert.equal(allCogs, 30); // Exact 10.00 + 20.00 = GH¢ 30.00!
  assert.equal(allProfit, 40.5); // 70.50 revenue - 30.00 COGS!

  // 2) Initial Ordinary -> Break-Bulk conversion of 2 packs @ GH¢ 10.00 -> 60 tablets = exact GH¢ 20.00 cost_remaining
  setupBreakBulkLocalFixture({
    medOrdinary: {
      id: 'med-conv-10',
      name: 'Zincovit Pack',
      generic_name: 'Multivitamin',
      category: 'Vitamins',
      selling_price: 18,
      cost_price: 10,
      stock_quantity: 2,
      break_bulk: false,
    },
    medicine_batches: [
      {
        id: 'bat-conv-10',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-conv-10',
        batch_number: 'BN-Z1',
        expiry_date: '2028-12-31',
        quantity_received: 2,
        quantity_remaining: 2,
        unit_cost: 10,
        selling_price: 18,
        supplier_id: null,
        supplier_name: '',
        is_opening_balance: true,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:00:00Z',
      },
    ],
  });
  const storeConv = await loadStore('local');
  await storeConv.updateMedicineWithBreakBulk({
    medicineId: 'med-conv-10',
    name: 'Zincovit Pack',
    generic_name: 'Multivitamin',
    brand: 'Apex',
    category: 'Vitamins',
    strength: '30s',
    supplier_id: null,
    supplier_name: '',
    requires_prescription: false,
    breakBulk: true,
    unitsPerPack: 30,
    tabletsPerStrip: 10,
    packPrice: 18,
    stripPrice: 6.5,
    tabletPrice: 0.8,
    packCost: 10,
    targetStockQuantity: 60,
    stockAdjustmentReason: 'Convert 2 packs to 60 tablets',
    idempotencyKey: 'conv_zinc_2p',
  });
  const convBatch = readLocalDb().medicine_batches.find((b) => b.id === 'bat-conv-10');
  assert.equal(convBatch.quantity_remaining, 60);
  assert.equal(convBatch.total_acquisition_cost, 20);
  assert.equal(convBatch.cost_remaining, 20);

  // 3) Static SQL checks for additive exact cost columns & 8-arg adjust_medicine_stock
  const normalized = sqlV20303.replace(/\r\n/g, '\n');
  assert.match(normalized, /add column if not exists pack_cost numeric\(12, 2\)/i);
  assert.match(normalized, /add column if not exists total_acquisition_cost numeric\(14, 2\)/i);
  assert.match(normalized, /add column if not exists cost_remaining numeric\(14, 2\)/i);
  assert.match(normalized, /add column if not exists cost_total numeric\(12, 2\)/i);
  assert.match(normalized, /\('adjust_medicine_stock',\s*8\)/i);
  assert.ok(normalized.includes("'pack_cost'"));
});

// ============================================================================
// 23. Final Conversion Fix — Exact 30-Pack-to-30-Tablet Scenario (Old = New = 30)
// ============================================================================

test('23. Ordinary->Break-Bulk conversion handles 30 packs -> user confirms 1 pack (30 tablets, old === new === 30) with exact cost pool, audit trail, FEFO sale, and void restoration', async () => {
  setupBreakBulkLocalFixture({
    medOrdinary: {
      id: 'med-30-to-30',
      name: 'Lonart Pack 30s',
      generic_name: 'Artemether + Lumefantrine',
      brand: 'Bliss',
      category: 'Tablets',
      strength: '20/120mg',
      selling_price: 18,
      cost_price: 10,
      stock_quantity: 30,
      batch_number: 'BN-30P',
      expiry_date: '2028-12-31',
      break_bulk: false,
    },
    medicine_batches: [
      {
        id: 'bat-30p-depleted',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-30-to-30',
        batch_number: 'BN-OLD-DEP',
        expiry_date: '2027-01-01',
        quantity_received: 5,
        quantity_remaining: 0,
        unit_cost: 8,
        selling_price: 15,
        supplier_id: null,
        supplier_name: '',
        is_opening_balance: false,
        created_at: '2026-08-01T00:00:00Z',
        updated_at: '2026-09-01T00:00:00Z',
      },
      {
        id: 'bat-30p-open',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-30-to-30',
        batch_number: 'BN-30P',
        expiry_date: '2028-12-31',
        quantity_received: 30,
        quantity_remaining: 30,
        unit_cost: 10,
        selling_price: 18,
        supplier_id: null,
        supplier_name: '',
        is_opening_balance: true,
        created_at: '2026-11-01T00:00:00Z',
        updated_at: '2026-11-01T00:00:00Z',
      },
    ],
  });

  // Seed a historical sale to verify historical records remain completely untouched
  const dbSeed = readLocalDb();
  dbSeed.sales.push({
    id: 'sale-hist-30p',
    receipt_number: 'PM-HIST-30P',
    patient_id: null,
    patient_name: 'Historical Customer',
    doctor_name: '',
    payment_method: 'Cash',
    is_credit: false,
    credit_paid: 18,
    total_amount: 18,
    total_profit: 8,
    items_count: 1,
    status: 'completed',
    void_reason: '',
    voided_at: null,
    created_at: '2026-10-01T10:00:00Z',
    items: [
      {
        id: 'si-hist-30p',
        sale_id: 'sale-hist-30p',
        medicine_id: 'med-30-to-30',
        medicine_name: 'Lonart Pack 30s',
        generic_name: 'Artemether + Lumefantrine',
        strength: '20/120mg',
        batch_number: 'BN-OLD-DEP',
        expiry_date: '2027-01-01',
        batch_id: null,
        dosage_instruction: '',
        quantity: 1,
        unit_type: 'item',
        units_deducted: 1,
        unit_price: 18,
        unit_cost: 10,
        line_total: 18,
        requires_prescription: false,
      },
    ],
  });
  localStorage.setItem('pharmamate_pos_local_db_v1', JSON.stringify(dbSeed));

  const store = await loadStore('local');
  const converted = await store.updateMedicineWithBreakBulk({
    medicineId: 'med-30-to-30',
    name: 'Lonart Pack 30s',
    generic_name: 'Artemether + Lumefantrine',
    brand: 'Bliss',
    category: 'Tablets',
    strength: '20/120mg',
    supplier_id: null,
    supplier_name: '',
    requires_prescription: false,
    breakBulk: true,
    unitsPerPack: 30,
    tabletsPerStrip: 10,
    packPrice: 18,
    stripPrice: 6.5,
    tabletPrice: 0.8,
    packCost: 10,
    targetStockQuantity: 30, // 1 pack = 30 tablets (old numeric === new numeric === 30!)
    stockAdjustmentReason: 'Confirmed 1 pack (30 tablets) on shelf',
    idempotencyKey: 'conv_30p_to_30t',
  });

  assert.equal(converted.break_bulk, true);
  assert.equal(converted.stock_quantity, 30);
  assert.equal(converted.pack_cost, 10);
  assert.equal(converted.cost_price, 0.33);

  const dbAfter = readLocalDb();
  const openBatch = dbAfter.medicine_batches.find((b) => b.id === 'bat-30p-open');
  const depBatch = dbAfter.medicine_batches.find((b) => b.id === 'bat-30p-depleted');

  // Open batch: 30 packs -> 900 tablets (GH¢ 300) -> reconciled -870 -> 30 tablets (EXACT GH¢ 10.00!)
  assert.equal(openBatch.quantity_remaining, 30);
  assert.equal(openBatch.quantity_received, 30); // NOT inflated as a new purchase!
  assert.equal(openBatch.total_acquisition_cost, 300);
  assert.equal(openBatch.cost_remaining, 10); // Exact cost of remaining 1 pack (NOT GH¢ 300.00!)
  assert.equal(openBatch.unit_cost, 0.33);

  // Depleted batch and historical sale are 100% untouched
  assert.equal(depBatch.quantity_remaining, 0);
  assert.equal(depBatch.unit_cost, 8);
  assert.equal(depBatch.selling_price, 15);
  assert.equal(depBatch.cost_remaining, undefined);
  assert.equal(dbAfter.sales.find((s) => s.id === 'sale-hist-30p').total_amount, 18);

  // Audit trail: +870 unit_conversion followed by -870 manual_adjustment (ZERO stock_received!)
  const movs = dbAfter.stock_movements
    .filter((m) => m.medicine_id === 'med-30-to-30')
    .slice()
    .reverse();
  assert.equal(movs.length, 2);
  assert.equal(movs[0].movement_type, 'manual_adjustment');
  assert.equal(movs[0].reference_type, 'unit_conversion');
  assert.equal(movs[0].quantity_before, 30);
  assert.equal(movs[0].quantity_changed, 870);
  assert.equal(movs[0].quantity_after, 900);
  assert.equal(movs[1].movement_type, 'manual_adjustment');
  assert.equal(movs[1].reference_type, 'adjustment');
  assert.equal(movs[1].quantity_before, 900);
  assert.equal(movs[1].quantity_changed, -870);
  assert.equal(movs[1].quantity_after, 30);
  assert.equal(movs.some((m) => m.movement_type === 'stock_received'), false);

  // Post-conversion checkout (3 strips) + void Strip #2 + re-sell -> EXACT GH¢ 10.00 COGS & GH¢ 9.50 profit!
  const sellOneStrip = async () =>
    store.completeSale({
      cart: [
        {
          medicine: readLocalDb().medicines.find((m) => m.id === 'med-30-to-30'),
          quantity: 1,
          dosage_instruction: '',
          sell_unit: 'strip',
          unit_price: 6.5,
          tablets_per_unit: 10,
        },
      ],
      patientId: null,
      patientName: 'Walk-in Customer',
      doctorName: '',
      paymentMethod: 'Cash',
      amountPaid: 6.5,
    });

  const s1 = await sellOneStrip();
  const s2 = await sellOneStrip();
  await store.voidSale(s2.id, 'Customer switched brand');
  const afterVoidBatch = readLocalDb().medicine_batches.find((b) => b.id === 'bat-30p-open');
  assert.equal(afterVoidBatch.quantity_remaining, 20);
  assert.equal(afterVoidBatch.cost_remaining, 6.67);

  const s2Redo = await sellOneStrip();
  const s3 = await sellOneStrip();
  const totalCogs =
    Math.round(
      (s1.items[0].cost_total + s2Redo.items[0].cost_total + s3.items[0].cost_total) * 100
    ) / 100;
  const totalProfit =
    Math.round((s1.total_profit + s2Redo.total_profit + s3.total_profit) * 100) / 100;
  assert.equal(totalCogs, 10);
  assert.equal(totalProfit, 9.5);
  assert.equal(readLocalDb().medicine_batches.find((b) => b.id === 'bat-30p-open').cost_remaining, 0);
});

// ============================================================================
// 24. Final Conversion Fix — Multi-Batch Conversion, Combined Cost Pool, FEFO & Void
// ============================================================================

test('24. Multi-batch Ordinary->Break-Bulk converts every open batch individually, preserves combined cost pool, leaves depleted untouched, and reconciles equal/lower/higher counts', async () => {
  const seedMultiBatch = () =>
    setupBreakBulkLocalFixture({
      medOrdinary: {
        id: 'med-mb-conv',
        name: 'Amoxil 30s',
        generic_name: 'Amoxicillin',
        brand: 'GSK',
        category: 'Antibiotic',
        strength: '500mg',
        selling_price: 18,
        cost_price: 10,
        stock_quantity: 30,
        batch_number: 'BN-M1',
        expiry_date: '2027-06-01',
        break_bulk: false,
      },
      medicine_batches: [
        {
          id: 'mb-depleted',
          user_id: 'local-pharmacist-1',
          medicine_id: 'med-mb-conv',
          batch_number: 'BN-M0',
          expiry_date: '2026-10-01',
          quantity_received: 5,
          quantity_remaining: 0,
          unit_cost: 8,
          selling_price: 15,
          supplier_id: null,
          supplier_name: '',
          is_opening_balance: false,
          created_at: '2026-08-01T00:00:00Z',
          updated_at: '2026-09-01T00:00:00Z',
        },
        {
          id: 'mb-open-1',
          user_id: 'local-pharmacist-1',
          medicine_id: 'med-mb-conv',
          batch_number: 'BN-M1',
          expiry_date: '2027-06-01',
          quantity_received: 10,
          quantity_remaining: 10,
          unit_cost: 10,
          selling_price: 18,
          supplier_id: null,
          supplier_name: '',
          is_opening_balance: true,
          created_at: '2026-10-01T00:00:00Z',
          updated_at: '2026-10-01T00:00:00Z',
        },
        {
          id: 'mb-open-2',
          user_id: 'local-pharmacist-1',
          medicine_id: 'med-mb-conv',
          batch_number: 'BN-M2',
          expiry_date: '2028-06-01',
          quantity_received: 20,
          quantity_remaining: 20,
          unit_cost: 10,
          selling_price: 18,
          supplier_id: null,
          supplier_name: '',
          is_opening_balance: false,
          created_at: '2026-11-01T00:00:00Z',
          updated_at: '2026-11-01T00:00:00Z',
        },
      ],
    });

  // Case A: Full conversion of all 30 packs across 2 open batches (10 + 20 -> 300 + 600 = 900 tablets, GH¢ 300.00)
  seedMultiBatch();
  const storeA = await loadStore('local');
  const convA = await storeA.updateMedicineWithBreakBulk({
    medicineId: 'med-mb-conv',
    name: 'Amoxil 30s',
    generic_name: 'Amoxicillin',
    brand: 'GSK',
    category: 'Antibiotic',
    strength: '500mg',
    supplier_id: null,
    supplier_name: '',
    requires_prescription: false,
    breakBulk: true,
    unitsPerPack: 30,
    tabletsPerStrip: 10,
    packPrice: 18,
    stripPrice: 6.5,
    tabletPrice: 0.8,
    packCost: 10,
    targetStockQuantity: 900,
    stockAdjustmentReason: 'Full 30-pack conversion',
    idempotencyKey: 'mb_conv_full',
  });
  assert.equal(convA.stock_quantity, 900);
  const dbA = readLocalDb();
  const b0A = dbA.medicine_batches.find((b) => b.id === 'mb-depleted');
  const b1A = dbA.medicine_batches.find((b) => b.id === 'mb-open-1');
  const b2A = dbA.medicine_batches.find((b) => b.id === 'mb-open-2');
  assert.equal(b0A.quantity_remaining, 0);
  assert.equal(b0A.unit_cost, 8);
  assert.equal(b1A.quantity_remaining, 300);
  assert.equal(b1A.quantity_received, 10);
  assert.equal(b1A.cost_remaining, 100);
  assert.equal(b2A.quantity_remaining, 600);
  assert.equal(b2A.quantity_received, 20);
  assert.equal(b2A.cost_remaining, 200);
  assert.equal(b1A.quantity_remaining + b2A.quantity_remaining, convA.stock_quantity);
  assert.equal(b1A.cost_remaining + b2A.cost_remaining, 300);

  // Audit movements: 2 unit_conversion entries (+290 for M1, +580 for M2), zero stock_received
  const movsA = dbA.stock_movements
    .filter((m) => m.medicine_id === 'med-mb-conv')
    .slice()
    .reverse();
  assert.equal(movsA.length, 2);
  assert.equal(movsA[0].reference_type, 'unit_conversion');
  assert.equal(movsA[0].batch_id, 'mb-open-1');
  assert.equal(movsA[0].quantity_before, 30);
  assert.equal(movsA[0].quantity_changed, 290);
  assert.equal(movsA[0].quantity_after, 320);
  assert.equal(movsA[1].reference_type, 'unit_conversion');
  assert.equal(movsA[1].batch_id, 'mb-open-2');
  assert.equal(movsA[1].quantity_before, 320);
  assert.equal(movsA[1].quantity_changed, 580);
  assert.equal(movsA[1].quantity_after, 900);

  // FEFO cross-batch checkout: 10 packs (300t from M1) + 1 strip (10t from M2) = GH¢ 186.50
  const fefoSale = await storeA.completeSale({
    cart: [
      {
        medicine: readLocalDb().medicines.find((m) => m.id === 'med-mb-conv'),
        quantity: 10,
        dosage_instruction: '',
        sell_unit: 'pack',
        unit_price: 18,
        tablets_per_unit: 30,
      },
      {
        medicine: readLocalDb().medicines.find((m) => m.id === 'med-mb-conv'),
        quantity: 1,
        dosage_instruction: '',
        sell_unit: 'strip',
        unit_price: 6.5,
        tablets_per_unit: 10,
      },
    ],
    patientId: null,
    patientName: 'Walk-in Customer',
    doctorName: '',
    paymentMethod: 'Cash',
    amountPaid: 186.5,
  });
  const saleCogs =
    Math.round(fefoSale.items.reduce((s, it) => s + (it.cost_total ?? 0), 0) * 100) / 100;
  assert.equal(saleCogs, 103.33); // 100.00 (M1) + 3.33 (M2)
  assert.equal(readLocalDb().medicine_batches.find((b) => b.id === 'mb-open-1').quantity_remaining, 0);
  assert.equal(readLocalDb().medicine_batches.find((b) => b.id === 'mb-open-1').cost_remaining, 0);
  assert.equal(readLocalDb().medicine_batches.find((b) => b.id === 'mb-open-2').quantity_remaining, 590);
  assert.equal(readLocalDb().medicine_batches.find((b) => b.id === 'mb-open-2').cost_remaining, 196.67);

  // Void restores exact quantities & cost pools back to BOTH batches
  await storeA.voidSale(fefoSale.id, 'Order canceled');
  assert.equal(readLocalDb().medicines.find((m) => m.id === 'med-mb-conv').stock_quantity, 900);
  assert.equal(readLocalDb().medicine_batches.find((b) => b.id === 'mb-open-1').quantity_remaining, 300);
  assert.equal(readLocalDb().medicine_batches.find((b) => b.id === 'mb-open-1').cost_remaining, 100);
  assert.equal(readLocalDb().medicine_batches.find((b) => b.id === 'mb-open-2').quantity_remaining, 600);
  assert.equal(readLocalDb().medicine_batches.find((b) => b.id === 'mb-open-2').cost_remaining, 200);

  // Case B: Multi-batch 30 packs -> user confirms 1 pack (30 tablets, old === new === 30)
  seedMultiBatch();
  const storeB = await loadStore('local');
  const convB = await storeB.updateMedicineWithBreakBulk({
    medicineId: 'med-mb-conv',
    name: 'Amoxil 30s',
    generic_name: 'Amoxicillin',
    brand: 'GSK',
    category: 'Antibiotic',
    strength: '500mg',
    supplier_id: null,
    supplier_name: '',
    requires_prescription: false,
    breakBulk: true,
    unitsPerPack: 30,
    tabletsPerStrip: 10,
    packPrice: 18,
    stripPrice: 6.5,
    tabletPrice: 0.8,
    packCost: 10,
    targetStockQuantity: 30,
    stockAdjustmentReason: 'Reconcile to 1 pack',
    idempotencyKey: 'mb_conv_30t',
  });
  assert.equal(convB.stock_quantity, 30);
  const dbB = readLocalDb();
  assert.equal(dbB.medicine_batches.find((b) => b.id === 'mb-open-1').quantity_remaining, 0);
  assert.equal(dbB.medicine_batches.find((b) => b.id === 'mb-open-1').cost_remaining, 0);
  assert.equal(dbB.medicine_batches.find((b) => b.id === 'mb-open-2').quantity_remaining, 30);
  assert.equal(dbB.medicine_batches.find((b) => b.id === 'mb-open-2').cost_remaining, 10);

  // Case C: Multi-batch 30 packs -> user confirms 32 packs (960 tablets, upward adjustment +60t)
  seedMultiBatch();
  const storeC = await loadStore('local');
  const convC = await storeC.updateMedicineWithBreakBulk({
    medicineId: 'med-mb-conv',
    name: 'Amoxil 30s',
    generic_name: 'Amoxicillin',
    brand: 'GSK',
    category: 'Antibiotic',
    strength: '500mg',
    supplier_id: null,
    supplier_name: '',
    requires_prescription: false,
    breakBulk: true,
    unitsPerPack: 30,
    tabletsPerStrip: 10,
    packPrice: 18,
    stripPrice: 6.5,
    tabletPrice: 0.8,
    packCost: 10,
    targetStockQuantity: 960,
    stockAdjustmentReason: 'Found 2 extra packs',
    idempotencyKey: 'mb_conv_960t',
  });
  assert.equal(convC.stock_quantity, 960);
  const dbC = readLocalDb();
  const sumRemC = dbC.medicine_batches
    .filter((b) => b.medicine_id === 'med-mb-conv')
    .reduce((s, b) => s + b.quantity_remaining, 0);
  const sumCostC =
    Math.round(
      dbC.medicine_batches
        .filter((b) => b.medicine_id === 'med-mb-conv' && b.quantity_remaining > 0)
        .reduce((s, b) => s + (b.cost_remaining ?? 0), 0) * 100
    ) / 100;
  assert.equal(sumRemC, 960);
  assert.equal(sumCostC, 320); // GH¢ 300.00 + 2 extra packs @ GH¢ 10.00
});

// ============================================================================
// 25. Final Conversion Fix — Unsafe Conversion Rejections & Static SQL/UI Guards
// ============================================================================

test('25. Unsafe conversions (stock drift, multi-cost open batches, 0-stock batch pollution) are rejected atomically; SQL & InventoryPage wire explicit conversion', async () => {
  // 1) Pre-existing stock drift (medicine=30, batch sum=25) -> REJECTED with 100% rollback
  setupBreakBulkLocalFixture({
    medOrdinary: {
      id: 'med-drift-1',
      name: 'Drifted Med',
      generic_name: 'Generic',
      category: 'Tablets',
      selling_price: 18,
      cost_price: 10,
      stock_quantity: 30,
      break_bulk: false,
    },
    medicine_batches: [
      {
        id: 'bat-drift-1',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-drift-1',
        batch_number: 'BN-D1',
        expiry_date: '2028-12-31',
        quantity_received: 25,
        quantity_remaining: 25,
        unit_cost: 10,
        selling_price: 18,
        supplier_id: null,
        supplier_name: '',
        is_opening_balance: true,
        created_at: '2026-11-01T00:00:00Z',
        updated_at: '2026-11-01T00:00:00Z',
      },
    ],
  });
  const storeDrift = await loadStore('local');
  const snapDrift = JSON.stringify(readLocalDb());
  await assert.rejects(
    () =>
      storeDrift.updateMedicineWithBreakBulk({
        medicineId: 'med-drift-1',
        name: 'Drifted Med',
        generic_name: 'Generic',
        brand: '',
        category: 'Tablets',
        strength: '',
        supplier_id: null,
        supplier_name: '',
        requires_prescription: false,
        breakBulk: true,
        unitsPerPack: 30,
        tabletsPerStrip: 10,
        packPrice: 18,
        stripPrice: 6.5,
        tabletPrice: 0.8,
        packCost: 10,
        targetStockQuantity: 900,
      }),
    /does not match batch total/i
  );
  assert.equal(JSON.stringify(readLocalDb()), snapDrift);

  // 2) Converting a 0-stock ordinary medicine while simultaneously injecting positive stock -> REJECTED
  setupBreakBulkLocalFixture({
    medOrdinary: {
      id: 'med-zero-conv',
      name: 'Zero Stock Med',
      generic_name: 'Generic',
      category: 'Tablets',
      selling_price: 18,
      cost_price: 10,
      stock_quantity: 0,
      break_bulk: false,
    },
    medicine_batches: [
      {
        id: 'bat-zero-dep',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-zero-conv',
        batch_number: 'BN-Z0',
        expiry_date: '2027-01-01',
        quantity_received: 5,
        quantity_remaining: 0,
        unit_cost: 8,
        selling_price: 15,
        supplier_id: null,
        supplier_name: '',
        is_opening_balance: true,
        created_at: '2026-09-01T00:00:00Z',
        updated_at: '2026-10-01T00:00:00Z',
      },
    ],
  });
  const storeZero = await loadStore('local');
  const snapZero = JSON.stringify(readLocalDb());
  await assert.rejects(
    () =>
      storeZero.updateMedicineWithBreakBulk({
        medicineId: 'med-zero-conv',
        name: 'Zero Stock Med',
        generic_name: 'Generic',
        brand: '',
        category: 'Tablets',
        strength: '',
        supplier_id: null,
        supplier_name: '',
        requires_prescription: false,
        breakBulk: true,
        unitsPerPack: 30,
        tabletsPerStrip: 10,
        packPrice: 18,
        stripPrice: 6.5,
        tabletPrice: 0.8,
        packCost: 10,
        targetStockQuantity: 30,
      }),
    /Use Quick Restock|historical 0-stock/i
  );
  assert.equal(JSON.stringify(readLocalDb()), snapZero);

  // 3) Static SQL checks for explicit per-batch conversion + post-conversion stock comparison
  const normalized = sqlV20303.replace(/\r\n/g, '\n');
  assert.match(normalized, /v_new_tablets\s*:=\s*v_old_packs\s*\*\s*p_units_per_pack/i);
  assert.match(normalized, /'unit_conversion'/);
  assert.match(normalized, /p_target_stock_quantity\s*<>\s*v_post_conv_stock/i);
  assert.match(normalized, /v_med\.stock_quantity::bigint\s*<>\s*v_open_stock/i);
  assert.match(normalized, /private\.batch_apply_delta\(\s*v_user_id,\s*p_medicine_id,\s*v_conv_batch\.id,\s*v_batch_delta,\s*false\s*\)/i);

  // 4) Static InventoryPage check: always passes targetStockQuantity on initial conversion
  const invSrc = fs.readFileSync(
    path.resolve(repoRoot, 'src/pages/InventoryPage.tsx'),
    'utf8'
  );
  assert.match(invSrc, /const isInitialBreakBulkConversion = Boolean\(/);
  assert.match(invSrc, /shouldSendTargetStock\s*\?\s*stockQty\s*:\s*null/);
});

// ============================================================================
// 26. HIGH-1 — Reject Voiding Pre-Conversion Ordinary ('item') Sale After
//     Break-Bulk Conversion (Atomic Pre-Check Across Multi-Item Sales)
// ============================================================================

test('26. HIGH-1: voiding a historical ordinary sale after converting that medicine to Break-Bulk is rejected atomically without mutating stock, batches, or credit', async () => {
  setupBreakBulkLocalFixture({
    medOrdinary: {
      id: 'med-h1-conv',
      name: 'Zincovit Pack',
      generic_name: 'Multivitamin',
      category: 'Vitamins',
      selling_price: 18,
      cost_price: 10,
      stock_quantity: 5,
      batch_number: 'BN-H1',
      expiry_date: '2028-12-31',
      break_bulk: false,
    },
    medicine_batches: [
      {
        id: 'bat-h1-open',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-h1-conv',
        batch_number: 'BN-H1',
        expiry_date: '2028-12-31',
        quantity_received: 5,
        quantity_remaining: 5,
        unit_cost: 10,
        selling_price: 18,
        supplier_id: null,
        supplier_name: '',
        is_opening_balance: true,
        created_at: '2026-10-01T00:00:00Z',
        updated_at: '2026-10-01T00:00:00Z',
      },
    ],
  });

  const store = await loadStore('local');
  // 1) Complete an ordinary ('item') credit sale of 1 pack BEFORE Break-Bulk conversion
  const histSale = await store.completeSale({
    cart: [
      {
        medicine: readLocalDb().medicines.find((m) => m.id === 'med-h1-conv'),
        quantity: 1,
        dosage_instruction: '',
        sell_unit: 'item',
        unit_price: 18,
        tablets_per_unit: 1,
      },
    ],
    patientId: 'pat-1',
    patientName: 'Kwame Mensah',
    doctorName: '',
    paymentMethod: 'Credit',
    amountPaid: 0,
  });
  assert.equal(histSale.items[0].unit_type, 'item');
  assert.equal(readLocalDb().medicines.find((m) => m.id === 'med-h1-conv').stock_quantity, 4);

  // 2) Convert remaining 4 packs to Break-Bulk (4 x 30 = 120 tablets, GH¢ 40.00 cost pool)
  await store.updateMedicineWithBreakBulk({
    medicineId: 'med-h1-conv',
    name: 'Zincovit Pack',
    generic_name: 'Multivitamin',
    brand: '',
    category: 'Vitamins',
    strength: '',
    supplier_id: null,
    supplier_name: '',
    requires_prescription: false,
    breakBulk: true,
    unitsPerPack: 30,
    tabletsPerStrip: 10,
    packPrice: 18,
    stripPrice: 6.5,
    tabletPrice: 0.8,
    packCost: 10,
    targetStockQuantity: 120,
  });

  const snapBeforeVoid = JSON.stringify(readLocalDb());

  // 3) Attempt to void the pre-conversion 'item' sale -> MUST REJECT atomically!
  await assert.rejects(
    () => store.voidSale(histSale.id, 'Customer returned pack'),
    /Cannot automatically void historical ordinary sale.*converted to Break-Bulk/i
  );

  // Zero mutation to stock, batch cost_remaining, sale status, or patient amount_owed!
  assert.equal(JSON.stringify(readLocalDb()), snapBeforeVoid);
});

// ============================================================================
// 27. HIGH-2 — Cross-RPC Creation Idempotency Protection & Exact pack_cost Check
// ============================================================================

test('27. HIGH-2: reusing an ordinary creation idempotency key in Break-Bulk creation is rejected without mutation, and conflicting pack_cost retries are rejected', async () => {
  setupBreakBulkLocalFixture();
  const store = await loadStore('local');

  // 1) Create an Ordinary medicine with idempotency key 'create_med:shared_h2_key'
  const ordKey = 'create_med:shared_h2_key';
  const ordMed = await store.addMedicine(
    {
      name: 'Zincovit 30s',
      generic_name: 'Multivitamin',
      brand: 'Apex',
      category: 'Vitamins',
      strength: '30s',
      selling_price: 0.8,
      cost_price: 0.33,
      stock_quantity: 30,
      batch_number: 'BN-ORD-H2',
      expiry_date: '2028-12-31',
      supplier_id: null,
      supplier_name: '',
      requires_prescription: false,
    },
    ordKey
  );
  assert.equal(Boolean(ordMed.break_bulk), false);
  const snapAfterOrd = JSON.stringify(readLocalDb());

  // Attempt to reuse that EXACT same key via addBreakBulkMedicine with matching tablet_price/tablet_cost
  await assert.rejects(
    () =>
      store.addBreakBulkMedicine(
        {
          name: 'Zincovit 30s',
          generic_name: 'Multivitamin',
          brand: 'Apex',
          category: 'Vitamins',
          strength: '30s',
          stock_quantity: 30,
          batch_number: 'BN-ORD-H2',
          expiry_date: '2028-12-31',
          supplier_id: null,
          supplier_name: '',
          requires_prescription: false,
          unitsPerPack: 30,
          tabletsPerStrip: 10,
          packPrice: 18,
          stripPrice: 6.5,
          tabletPrice: 0.8,
          packCost: 10, // round(10/30, 2) === 0.33 (matches ordMed.cost_price!)
        },
        ordKey
      ),
    /already used to create an ordinary medicine/i
  );
  // Ordinary medicine and opening batch MUST remain 100% untouched!
  assert.equal(JSON.stringify(readLocalDb()), snapAfterOrd);

  // 2) Create a Break-Bulk medicine with packCost = 10.00 (tabletCost = 0.33)
  const bbKey = 'create_med:bb_packcost_h2';
  const bbMed = await store.addBreakBulkMedicine(
    {
      name: 'Zincovit BB',
      generic_name: 'Multivitamin',
      brand: 'Apex',
      category: 'Vitamins',
      strength: '30s',
      stock_quantity: 30,
      batch_number: 'BN-BB-H2',
      expiry_date: '2028-12-31',
      supplier_id: null,
      supplier_name: '',
      requires_prescription: false,
      unitsPerPack: 30,
      tabletsPerStrip: 10,
      packPrice: 18,
      stripPrice: 6.5,
      tabletPrice: 0.8,
      packCost: 10.0,
    },
    bbKey
  );
  assert.equal(bbMed.pack_cost, 10);

  // Retry with DIFFERENT packCost = 10.04 (still rounds to tabletCost = 0.33!) -> MUST REJECT!
  await assert.rejects(
    () =>
      store.addBreakBulkMedicine(
        {
          name: 'Zincovit BB',
          generic_name: 'Multivitamin',
          brand: 'Apex',
          category: 'Vitamins',
          strength: '30s',
          stock_quantity: 30,
          batch_number: 'BN-BB-H2',
          expiry_date: '2028-12-31',
          supplier_id: null,
          supplier_name: '',
          requires_prescription: false,
          unitsPerPack: 30,
          tabletsPerStrip: 10,
          packPrice: 18,
          stripPrice: 6.5,
          tabletPrice: 0.8,
          packCost: 10.04,
        },
        bbKey
      ),
    /different Break-Bulk settings/i
  );

  // Exact identical retry with packCost = 10.00 -> SUCCEEDS idempotently
  const bbRetry = await store.addBreakBulkMedicine(
    {
      name: 'Zincovit BB',
      generic_name: 'Multivitamin',
      brand: 'Apex',
      category: 'Vitamins',
      strength: '30s',
      stock_quantity: 30,
      batch_number: 'BN-BB-H2',
      expiry_date: '2028-12-31',
      supplier_id: null,
      supplier_name: '',
      requires_prescription: false,
      unitsPerPack: 30,
      tabletsPerStrip: 10,
      packPrice: 18,
      stripPrice: 6.5,
      tabletPrice: 0.8,
      packCost: 10.0,
    },
    bbKey
  );
  assert.equal(bbRetry.id, bbMed.id);
});

// ============================================================================
// 28. HIGH-3 — Customer Return & Positive Manual Adjustment Use Target Batch's
//     Own Acquisition Cost Basis After Supplier Price Increase
// ============================================================================

test('28. HIGH-3: customer_return and positive manual_adjustment to an older batch preserve that batch cost basis instead of newer medicines.pack_cost', async () => {
  setupBreakBulkLocalFixture();
  const store = await loadStore('local');

  // Batch A: 30 tablets @ GH¢ 10.00/pack (expiring earlier)
  const med = await store.addBreakBulkMedicine({
    name: 'Zincovit MultiCost',
    generic_name: 'Multivitamin',
    brand: 'Apex',
    category: 'Vitamins',
    strength: '30s',
    stock_quantity: 30,
    batch_number: 'BN-OLD-10',
    expiry_date: '2027-06-30',
    supplier_id: null,
    supplier_name: '',
    requires_prescription: false,
    unitsPerPack: 30,
    tabletsPerStrip: 10,
    packPrice: 18,
    stripPrice: 6.5,
    tabletPrice: 0.8,
    packCost: 10,
  });

  // Sell 1 strip (10 tablets) from Batch A -> 20 remaining, cost_remaining = 6.67
  await store.completeSale({
    cart: [
      {
        medicine: readLocalDb().medicines.find((m) => m.id === med.id),
        quantity: 1,
        dosage_instruction: '',
        sell_unit: 'strip',
        unit_price: 6.5,
        tablets_per_unit: 10,
      },
    ],
    patientId: null,
    patientName: 'Walk-in Customer',
    doctorName: '',
    paymentMethod: 'Cash',
    amountPaid: 6.5,
  });
  assert.equal(
    readLocalDb().medicine_batches.find((b) => b.batch_number === 'BN-OLD-10').cost_remaining,
    6.67
  );

  // Supplier price increases to GH¢ 15.00/pack; update reference pack_cost & restock Batch B
  await store.configureMedicineBreakBulk({
    medicineId: med.id,
    breakBulk: true,
    unitsPerPack: 30,
    tabletsPerStrip: 10,
    packPrice: 24,
    stripPrice: 8.5,
    tabletPrice: 1.0,
    packCost: 15,
  });
  await store.adjustMedicineStock({
    medicineId: med.id,
    movementType: 'stock_received',
    quantityChange: 30,
    reason: 'New supplier delivery at GH¢ 15/pack',
    newBatchNumber: 'BN-NEW-15',
    newExpiryDate: '2028-12-31',
  });
  assert.equal(
    readLocalDb().medicine_batches.find((b) => b.batch_number === 'BN-NEW-15').cost_remaining,
    15
  );

  // 1) Customer returns 10 tablets to older Batch A (BN-OLD-10) -> must restore to EXACT GH¢ 10.00 (NOT 6.67 + 5.00 = 11.67!)
  await store.adjustMedicineStock({
    medicineId: med.id,
    movementType: 'customer_return',
    quantityChange: 10,
    reason: 'Customer returned unopened strip',
    newBatchNumber: 'BN-OLD-10',
    newExpiryDate: '2027-06-30',
  });
  const batchAAfterReturn = readLocalDb().medicine_batches.find(
    (b) => b.batch_number === 'BN-OLD-10'
  );
  assert.equal(batchAAfterReturn.quantity_remaining, 30);
  assert.equal(batchAAfterReturn.cost_remaining, 10);

  // 2) Positive manual_adjustment (+15 tablets) to older Batch A -> uses Batch A's own basis (GH¢ 5.00, NOT GH¢ 7.50 from pack_cost=15!)
  await store.adjustMedicineStock({
    medicineId: med.id,
    movementType: 'manual_adjustment',
    quantityChange: 15,
    reason: 'Shelf recount found 15 extra tablets from Batch A',
    newBatchNumber: 'BN-OLD-10',
    newExpiryDate: '2027-06-30',
  });
  const batchAAfterAdj = readLocalDb().medicine_batches.find(
    (b) => b.batch_number === 'BN-OLD-10'
  );
  assert.equal(batchAAfterAdj.quantity_remaining, 45);
  assert.equal(batchAAfterAdj.cost_remaining, 15); // 10.00 + (10.00 * 15 / 30 = 5.00) = 15.00 (NOT 17.50!)
});

// ============================================================================
// 29. HIGH-4 — Reject Disabling Break-Bulk While Simultaneously Adding Stock
// ============================================================================

test('29. HIGH-4: disabling Break-Bulk at 0 stock while simultaneously supplying positive ordinary stock is rejected atomically; disabling at 0 then restocking succeeds', async () => {
  setupBreakBulkLocalFixture({
    medBreakBulk: {
      id: 'med-h4-disable',
      stock_quantity: 0,
      break_bulk: true,
      units_per_pack: 30,
      tablets_per_strip: 10,
      pack_price: 18,
      strip_price: 6.5,
      tablet_price: 0.8,
      pack_cost: 10,
      cost_price: 0.33,
      selling_price: 0.8,
    },
    medicine_batches: [
      {
        id: 'bat-h4-dep',
        user_id: 'local-pharmacist-1',
        medicine_id: 'med-h4-disable',
        batch_number: 'BN-H4-TAB',
        expiry_date: '2028-06-30',
        quantity_received: 30,
        quantity_remaining: 0,
        unit_cost: 0.33,
        total_acquisition_cost: 10,
        cost_remaining: 0,
        selling_price: 0.8,
        supplier_id: null,
        supplier_name: '',
        is_opening_balance: true,
        created_at: '2026-10-01T00:00:00Z',
        updated_at: '2026-11-01T00:00:00Z',
      },
    ],
  });

  const store = await loadStore('local');
  const snapBefore = JSON.stringify(readLocalDb());

  // Attempt to disable Break-Bulk AND inject 5 ordinary packs simultaneously -> REJECTED!
  await assert.rejects(
    () =>
      store.updateMedicineWithBreakBulk({
        medicineId: 'med-h4-disable',
        name: 'Lonart DS',
        generic_name: 'Artemether + Lumefantrine',
        brand: 'Bliss',
        category: 'Antimalarial',
        strength: '80/480mg',
        supplier_id: null,
        supplier_name: '',
        requires_prescription: false,
        breakBulk: false,
        ordinarySellingPrice: 18,
        ordinaryCostPrice: 10,
        targetStockQuantity: 5,
      }),
    /Disable Break-Bulk at 0 stock first.*Quick Restock/i
  );
  assert.equal(JSON.stringify(readLocalDb()), snapBefore);

  // Clean 2-step workflow: disable at 0 stock first, then receive 5 ordinary packs into a fresh batch
  const disabled = await store.updateMedicineWithBreakBulk({
    medicineId: 'med-h4-disable',
    name: 'Lonart DS',
    generic_name: 'Artemether + Lumefantrine',
    brand: 'Bliss',
    category: 'Antimalarial',
    strength: '80/480mg',
    supplier_id: null,
    supplier_name: '',
    requires_prescription: false,
    breakBulk: false,
    ordinarySellingPrice: 18,
    ordinaryCostPrice: 10,
    targetStockQuantity: 0,
  });
  assert.equal(disabled.break_bulk, false);
  assert.equal(disabled.cost_price, 10);

  await store.adjustMedicineStock({
    medicineId: 'med-h4-disable',
    movementType: 'stock_received',
    quantityChange: 5,
    reason: 'New ordinary pack delivery',
    newBatchNumber: 'BN-H4-ORD',
    newExpiryDate: '2029-01-31',
  });
  const freshOrdBatch = readLocalDb().medicine_batches.find(
    (b) => b.batch_number === 'BN-H4-ORD'
  );
  assert.equal(freshOrdBatch.quantity_remaining, 5);
  assert.equal(freshOrdBatch.unit_cost, 10);
  // Historical tablet batch remains untouched at 0
  assert.equal(
    readLocalDb().medicine_batches.find((b) => b.id === 'bat-h4-dep').quantity_remaining,
    0
  );
});

// ============================================================================
// 30. MEDIUM-1, MEDIUM-3, LOW-1 & LOW-2 — Dashboard Top 5 Base Units, Local
//     Multi-Batch Parity & FEFO Sync, and Final Static SQL Verification
// ============================================================================

test('30. MEDIUM-1/MEDIUM-3/LOW-1/LOW-2: Dashboard Top 5 ranks mixed units by base tablets, local multi-batch adjustments & FEFO sync match PostgreSQL, and SQL passes final checks', async () => {
  // 1) MEDIUM-1: buildWeeklyTopSellingMedicines ranks 1 pack (100t) + 2 strips (20t) = 120t ABOVE 5 single tablets!
  const refNow = new Date('2026-12-30T15:00:00Z');
  const mockSales = [
    {
      id: 'sale-w1',
      status: 'completed',
      created_at: '2026-12-30T10:00:00Z',
      items: [
        {
          id: 'si-w1',
          medicine_id: 'med-pack',
          medicine_name: 'Lonart DS',
          strength: '80/480mg',
          quantity: 1,
          unit_type: 'pack',
          units_deducted: 100,
          line_total: 80,
        },
        {
          id: 'si-w2',
          medicine_id: 'med-pack',
          medicine_name: 'Lonart DS',
          strength: '80/480mg',
          quantity: 2,
          unit_type: 'strip',
          units_deducted: 20,
          line_total: 20,
        },
      ],
    },
    {
      id: 'sale-w2',
      status: 'completed',
      created_at: '2026-12-30T11:00:00Z',
      items: [
        {
          id: 'si-w3',
          medicine_id: 'med-tab',
          medicine_name: 'Paracetamol',
          strength: '500mg',
          quantity: 5,
          unit_type: 'tablet',
          units_deducted: 5,
          line_total: 7.5,
        },
      ],
    },
    {
      id: 'sale-w3-voided',
      status: 'voided',
      created_at: '2026-12-30T12:00:00Z',
      items: [
        {
          id: 'si-w4',
          medicine_id: 'med-tab',
          medicine_name: 'Paracetamol',
          strength: '500mg',
          quantity: 50,
          unit_type: 'item',
          units_deducted: 50,
          line_total: 100,
        },
      ],
    },
  ];
  const top5 = buildWeeklyTopSellingMedicines(mockSales, refNow, 5);
  assert.equal(top5.length, 2);
  assert.equal(top5[0].name, 'Lonart DS 80/480mg');
  assert.equal(top5[0].quantity, 120); // 100 + 20 base tablets (NOT 1 + 2 = 3!)
  assert.equal(top5[0].revenue, 100);
  assert.equal(top5[1].name, 'Paracetamol 500mg');
  assert.equal(top5[1].quantity, 5); // Voided sale excluded!

  // 2) MEDIUM-3: Multi-batch local adjustMedicineStock (:part:N movements, batch_id, FEFO metadata sync)
  setupBreakBulkLocalFixture();
  const store = await loadStore('local');
  const med = await store.addBreakBulkMedicine({
    name: 'Cefuroxime 30s',
    generic_name: 'Cefuroxime',
    brand: 'GSK',
    category: 'Antibiotic',
    strength: '500mg',
    stock_quantity: 30,
    batch_number: 'BN-EARLY',
    expiry_date: '2027-06-30',
    supplier_id: null,
    supplier_name: '',
    requires_prescription: false,
    unitsPerPack: 30,
    tabletsPerStrip: 10,
    packPrice: 30,
    stripPrice: 12,
    tabletPrice: 1.5,
    packCost: 15,
  });

  // Receive a LATER-expiring batch -> medicines.batch_number / expiry_date MUST stay pinned to FEFO BN-EARLY!
  await store.adjustMedicineStock({
    medicineId: med.id,
    movementType: 'stock_received',
    quantityChange: 30,
    reason: 'Second batch delivery',
    newBatchNumber: 'BN-LATER',
    newExpiryDate: '2028-12-31',
  });
  const medAfterRestock = readLocalDb().medicines.find((m) => m.id === med.id);
  assert.equal(medAfterRestock.stock_quantity, 60);
  assert.equal(medAfterRestock.batch_number, 'BN-EARLY');
  assert.equal(medAfterRestock.expiry_date, '2027-06-30');

  // Deduct 40 damaged tablets across BOTH batches -> emits :part:1 (30t BN-EARLY) & :part:2 (10t BN-LATER)
  // AND advances medicines.batch_number / expiry_date to BN-LATER (FEFO sync)!
  await store.adjustMedicineStock({
    medicineId: med.id,
    movementType: 'damaged',
    quantityChange: -40,
    reason: 'Water damage across two boxes',
    idempotencyKey: 'dmg_multi_m3',
  });
  const dbAfterDmg = readLocalDb();
  const medAfterDmg = dbAfterDmg.medicines.find((m) => m.id === med.id);
  assert.equal(medAfterDmg.stock_quantity, 20);
  assert.equal(medAfterDmg.batch_number, 'BN-LATER');
  assert.equal(medAfterDmg.expiry_date, '2028-12-31');

  const dmgMovs = dbAfterDmg.stock_movements
    .filter((m) => m.medicine_id === med.id && m.movement_type === 'damaged')
    .slice()
    .reverse();
  assert.equal(dmgMovs.length, 2);
  assert.equal(dmgMovs[0].idempotency_key, 'dmg_multi_m3');
  assert.equal(dmgMovs[0].batch_number, 'BN-EARLY');
  assert.equal(dmgMovs[0].quantity_changed, -30);
  assert.ok(dmgMovs[0].batch_id);
  assert.equal(dmgMovs[1].idempotency_key, 'dmg_multi_m3:part:2');
  assert.equal(dmgMovs[1].batch_number, 'BN-LATER');
  assert.equal(dmgMovs[1].quantity_changed, -10);
  assert.ok(dmgMovs[1].batch_id);

  // 3) Static SQL checks for HIGH-1, HIGH-2, HIGH-3, HIGH-4, LOW-1, LOW-2
  const normalized = sqlV20303.replace(/\r\n/g, '\n');
  assert.match(normalized, /Cannot automatically void historical ordinary sale/i);
  assert.match(normalized, /create_med_idem:/);
  assert.match(normalized, /v_key_existed and not v_existing\.break_bulk/i);
  assert.match(normalized, /v_existing\.pack_cost is distinct from v_pack_cost/i);
  assert.match(normalized, /Disable Break-Bulk at 0 stock first/i);
  assert.match(normalized, /v_qty::bigint \* v_tablets_per_unit::bigint/i);
  assert.match(normalized, /all 7 break-bulk columns/i);
  assert.match(normalized, /all 8 public RPCs/i);
  assert.match(normalized, /all 13 protected columns/i);
  assert.doesNotMatch(normalized, /all 6 break-bulk columns/i);
  assert.doesNotMatch(normalized, /all 12 protected columns/i);

  // 4) Confirm DashboardPage wires buildWeeklyTopSellingMedicines
  const dashSrc = fs.readFileSync(
    path.resolve(repoRoot, 'src/pages/DashboardPage.tsx'),
    'utf8'
  );
  assert.match(dashSrc, /buildWeeklyTopSellingMedicines\(activeSales,\s*now,\s*5\)/);
});
