import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  createMemoryLocalStorage,
  loadBatchFoundation,
  loadStore,
  mockState,
  registerSupabaseMockHooks,
  repoRoot,
} from './helpers/supabaseMock.mjs';

registerSupabaseMockHooks();

const sqlV20301Path = path.join(
  repoRoot,
  'supabase',
  'PharmaMate_V2_03_01_batches.sql'
);
const sqlV20301 = fs.readFileSync(sqlV20301Path, 'utf8');
const sqlV20302Path = path.join(
  repoRoot,
  'supabase',
  'V2_03_02_checkout_payment_validation.sql'
);
const sqlV20302 = fs.readFileSync(sqlV20302Path, 'utf8');
const sqlSchema = fs.readFileSync(
  path.join(repoRoot, 'supabase', 'schema.sql'),
  'utf8'
);

function extractRpcParamsFromSql(sql, fnName) {
  const re = new RegExp(
    `create or replace function public\\.${fnName}\\s*\\(([\\s\\S]*?)\\)\\s*returns`,
    'i'
  );
  const match = sql.match(re);
  assert.ok(match, `Could not find public.${fnName} definition in SQL`);
  return match[1]
    .split(',')
    .map((line) => line.replace(/--.*$/gm, '').trim())
    .filter(Boolean)
    .map((part) => part.split(/\s+/)[0].toLowerCase());
}

const baseMedicineInput = {
  name: '  Paracetamol 500mg  ',
  generic_name: '  Acetaminophen  ',
  brand: '  Ernest Chemists  ',
  category: 'Painkiller',
  strength: '  500mg  ',
  selling_price: 5.5,
  cost_price: 3.0,
  stock_quantity: 999,
  batch_number: '  BN-NEW99  ',
  expiry_date: '2029-01-01',
  supplier_id: 'sup-1',
  supplier_name: '  Kinapharma Ltd  ',
  requires_prescription: false,
};

// ---------------------------------------------------------------------------
// 1. RUNTIME RPC SIGNATURE PARITY VS V2.03.01 SQL & SCHEMA.SQL (M5)
// ---------------------------------------------------------------------------

test('Runtime RPC calls from store.ts match SQL parameter names for all 7 public RPCs', async () => {
  const store = await loadStore('supabase');
  mockState.rpcHandler = async (name) => {
    if (name === 'create_medicine_with_opening_stock') {
      return {
        data: {
          id: 'med-1',
          name: 'Paracetamol 500mg',
          generic_name: 'Acetaminophen',
          brand: 'Ernest Chemists',
          category: 'Painkiller',
          strength: '500mg',
          selling_price: 5.5,
          cost_price: 3,
          stock_quantity: 10,
          batch_number: 'BN-1',
          expiry_date: '2029-01-01',
          supplier_id: null,
          supplier_name: '',
          requires_prescription: false,
          is_archived: false,
          created_at: '2026-12-28T00:00:00Z',
        },
        error: null,
      };
    }
    if (name === 'complete_sale') return { data: 'sale-1', error: null };
    if (name === 'void_sale') return { data: '2026-12-28T00:00:00Z', error: null };
    if (name === 'record_credit_payment') return { data: 25, error: null };
    if (name === 'adjust_medicine_stock') {
      return {
        data: {
          movement_id: 'sm-1',
          medicine_id: 'med-1',
          stock_quantity: 15,
          quantity_before: 10,
          quantity_changed: 5,
          quantity_after: 15,
          duplicate: false,
        },
        error: null,
      };
    }
    return { data: {}, error: null };
  };
  mockState.tableHandler = async (ctx) => {
    if (ctx.table === 'sales') {
      return {
        data: {
          id: 'sale-1',
          receipt_number: 'PM-1',
          payment_method: 'Cash',
          total_amount: 5.5,
          total_profit: 2.5,
          items_count: 1,
          status: 'completed',
          created_at: '2026-12-28T00:00:00Z',
        },
        error: null,
      };
    }
    return { data: [], error: null };
  };

  await store.addMedicine(
    { ...baseMedicineInput, stock_quantity: 10 },
    'create_med:parity-test-1'
  );
  await store.archiveMedicine('med-1', 'Discontinued');
  await store.restoreMedicine('med-1');
  await store.completeSale({
    cart: [
      {
        medicine: {
          id: 'med-1',
          name: 'Paracetamol 500mg',
          generic_name: 'Acetaminophen',
          brand: '',
          category: 'Painkiller',
          strength: '500mg',
          selling_price: 5.5,
          cost_price: 3,
          stock_quantity: 10,
          batch_number: 'BN-1',
          expiry_date: '2029-01-01',
          supplier_id: null,
          supplier_name: '',
          requires_prescription: false,
          created_at: '2026-01-01T00:00:00Z',
        },
        quantity: 1,
        dosage_instruction: '',
      },
    ],
    patientId: null,
    patientName: '',
    doctorName: '',
    paymentMethod: 'Cash',
    amountPaid: 5.5,
  });
  await store.voidSale('sale-1', 'Mistake');
  await store.adjustMedicineStock({
    medicineId: 'med-1',
    movementType: 'stock_received',
    quantityChange: 5,
    reason: 'Restock',
    idempotencyKey: 'adj:parity-test-1',
  });
  await store.recordPatientPayment('pat-1', 25, 'repay:parity-test-1');

  const byRpc = new Map(mockState.rpcCalls.map((c) => [c.name, Object.keys(c.params)]));
  const v20301Rpcs = [
    'create_medicine_with_opening_stock',
    'archive_medicine',
    'restore_medicine',
    'void_sale',
    'adjust_medicine_stock',
  ];
  for (const rpcName of v20301Rpcs) {
    assert.ok(byRpc.has(rpcName), `Expected runtime call to ${rpcName}`);
    assert.deepEqual(
      [...byRpc.get(rpcName)].sort(),
      [...extractRpcParamsFromSql(sqlV20301, rpcName)].sort(),
      `Runtime params for ${rpcName} must match V2.03.01 SQL`
    );
  }
  const v20302Rpcs = ['complete_sale', 'record_credit_payment'];
  for (const rpcName of v20302Rpcs) {
    assert.ok(byRpc.has(rpcName), `Expected runtime call to ${rpcName}`);
    assert.deepEqual(
      [...byRpc.get(rpcName)].sort(),
      [...extractRpcParamsFromSql(sqlV20302, rpcName)].sort(),
      `Runtime params for ${rpcName} must match V2.03.02 SQL`
    );
  }
  assert.ok(sqlSchema.includes('complete_sale'));
});

// ---------------------------------------------------------------------------
// 2. MEDICINE EDITING & FINDING C / H2 REGRESSIONS
// ---------------------------------------------------------------------------

test('H2: shouldLockBatchFields fails closed on unknown and detected, unlocks only when missing', async () => {
  const { shouldLockBatchFields } = await loadBatchFoundation();
  assert.equal(shouldLockBatchFields(false, 'unknown'), false);
  assert.equal(shouldLockBatchFields(false, 'missing'), false);
  assert.equal(shouldLockBatchFields(false, 'detected'), false);
  assert.equal(shouldLockBatchFields(true, 'unknown'), true);
  assert.equal(shouldLockBatchFields(true, 'detected'), true);
  assert.equal(shouldLockBatchFields(true, 'missing'), false);
});

test('updateMedicine pre-migration omits stock_quantity/archival cols and keeps batch fields', async () => {
  const { updateMedicine } = await loadStore('supabase');
  let capturedPayload = null;
  mockState.tableHandler = async (ctx) => {
    if (ctx.table === 'medicines' && ctx.op === 'update') {
      capturedPayload = ctx.payload;
      return {
        data: {
          id: 'med-1',
          ...ctx.payload,
          stock_quantity: 25,
          is_archived: false,
          created_at: '2026-01-01T00:00:00Z',
        },
        error: null,
      };
    }
    return { data: null, error: null };
  };

  const result = await updateMedicine('med-1', baseMedicineInput);
  assert.ok(capturedPayload, 'Expected update payload');
  for (const forbidden of [
    'stock_quantity',
    'is_archived',
    'archived_at',
    'archived_reason',
    'id',
    'user_id',
    'created_at',
    'updated_at',
  ]) {
    assert.equal(forbidden in capturedPayload, false, `${forbidden} must not be sent`);
  }
  assert.equal(capturedPayload.batch_number, 'BN-NEW99');
  assert.equal(capturedPayload.expiry_date, '2029-01-01');
  assert.equal(result.stock_quantity, 25);
});

test('Finding C: updateMedicine with lockBatchFields omits batch_number and expiry_date', async () => {
  const { updateMedicine } = await loadStore('supabase');
  let capturedPayload = null;
  mockState.tableHandler = async (ctx) => {
    if (ctx.table === 'medicines' && ctx.op === 'update') {
      capturedPayload = ctx.payload;
      return {
        data: {
          id: 'med-1',
          ...ctx.payload,
          batch_number: 'BN-ORIG',
          expiry_date: '2027-06-30',
          stock_quantity: 42,
          is_archived: false,
          created_at: '2026-01-01T00:00:00Z',
        },
        error: null,
      };
    }
    return { data: null, error: null };
  };

  const result = await updateMedicine('med-1', baseMedicineInput, {
    lockBatchFields: true,
  });
  assert.equal('batch_number' in capturedPayload, false);
  assert.equal('expiry_date' in capturedPayload, false);
  assert.equal('stock_quantity' in capturedPayload, false);
  assert.equal('is_archived' in capturedPayload, false);
  assert.equal(capturedPayload.name, 'Paracetamol 500mg');
  assert.equal(result.batch_number, 'BN-ORIG');
  assert.equal(result.expiry_date, '2027-06-30');
  assert.equal(result.stock_quantity, 42);
});

test('Finding C: local updateMedicine preserves stock_quantity and locked batch fields', async () => {
  globalThis.localStorage = createMemoryLocalStorage();
  const { addMedicine, updateMedicine } = await loadStore('local');
  const created = await addMedicine(
    {
      ...baseMedicineInput,
      name: 'Ibuprofen 400mg',
      stock_quantity: 12,
      batch_number: 'BN-IB01',
      expiry_date: '2027-09-10',
    },
    'create_med:finding-c-local-1'
  );

  const locked = await updateMedicine(
    created.id,
    {
      ...baseMedicineInput,
      name: 'Ibuprofen Tabs 400mg',
      stock_quantity: 999,
      batch_number: 'BN-CHANGED',
      expiry_date: '2030-12-31',
    },
    { lockBatchFields: true }
  );
  assert.equal(locked.name, 'Ibuprofen Tabs 400mg');
  assert.equal(locked.stock_quantity, 12);
  assert.equal(locked.batch_number, 'BN-IB01');
  assert.equal(locked.expiry_date, '2027-09-10');

  const unlocked = await updateMedicine(
    created.id,
    {
      ...baseMedicineInput,
      name: 'Ibuprofen Tabs 400mg',
      stock_quantity: 999,
      batch_number: 'BN-PREMIG',
      expiry_date: '2028-05-01',
    },
    { lockBatchFields: false }
  );
  assert.equal(unlocked.stock_quantity, 12);
  assert.equal(unlocked.batch_number, 'BN-PREMIG');
  assert.equal(unlocked.expiry_date, '2028-05-01');
});

// ---------------------------------------------------------------------------
// 3. MIGRATION DETECTION & BATCH / HISTORY COMPATIBILITY
// ---------------------------------------------------------------------------

test('classifyBatchFoundationError distinguishes missing table from other errors', async () => {
  const { classifyBatchFoundationError } = await loadBatchFoundation();
  assert.equal(classifyBatchFoundationError({ code: 'PGRST205', message: '' }), 'missing');
  assert.equal(classifyBatchFoundationError({ code: '42P01', message: '' }), 'missing');
  assert.equal(
    classifyBatchFoundationError({
      message: 'relation "public.medicine_batches" does not exist',
    }),
    'missing'
  );
  assert.equal(
    classifyBatchFoundationError({
      code: '42501',
      message: 'permission denied for table medicine_batches',
    }),
    'unknown'
  );
  assert.equal(
    classifyBatchFoundationError({
      code: 'PGRST002',
      message: 'Could not query the database for the schema cache.',
    }),
    'unknown'
  );
  // M2: PGRST002 MUST always be 'unknown' even if message mentions medicine_batches + schema cache
  assert.equal(
    classifyBatchFoundationError({
      code: 'PGRST002',
      message: 'Could not query medicine_batches from the schema cache while reloading.',
    }),
    'unknown'
  );
  assert.equal(
    classifyBatchFoundationError({ code: 'PGRST202', message: 'function foo missing' }),
    'unknown'
  );
  assert.equal(classifyBatchFoundationError(null), 'unknown');
});

test('detectBatchFoundation returns detected, missing, or unknown (fails closed, incl. M2 PGRST002)', async () => {
  const { detectBatchFoundation } = await loadStore('supabase');

  // Existing table with rows -> detected
  mockState.tableHandler = async () => ({ data: [{ id: 'b-1' }], error: null });
  assert.equal(await detectBatchFoundation(), 'detected');

  // Existing empty table -> detected
  mockState.tableHandler = async () => ({ data: [], error: null });
  assert.equal(await detectBatchFoundation(), 'detected');

  mockState.tableHandler = async () => ({
    data: null,
    error: { code: 'PGRST205', message: 'Could not find the table public.medicine_batches' },
  });
  assert.equal(await detectBatchFoundation(), 'missing');

  mockState.tableHandler = async () => ({
    data: null,
    error: { code: '42P01', message: 'relation "medicine_batches" does not exist' },
  });
  assert.equal(await detectBatchFoundation(), 'missing');

  mockState.tableHandler = async () => ({
    data: null,
    error: { code: '42501', message: 'permission denied for table medicine_batches' },
  });
  assert.equal(await detectBatchFoundation(), 'unknown');

  // M2: PGRST002 with medicine_batches + schema cache text must stay 'unknown'
  mockState.tableHandler = async () => ({
    data: null,
    error: {
      code: 'PGRST002',
      message: 'Could not find medicine_batches in schema cache (retrying)',
    },
  });
  assert.equal(await detectBatchFoundation(), 'unknown');

  mockState.tableHandler = async () => {
    throw new TypeError('Failed to fetch');
  };
  assert.equal(await detectBatchFoundation(), 'unknown');

  const localStore = await loadStore('local');
  assert.equal(await localStore.detectBatchFoundation(), 'detected');
});

test('loadMedicineBatches throws BatchesNotMigratedError on PGRST205/42P01, regular Error on 42501 & PGRST002', async () => {
  const { loadMedicineBatches, BatchesNotMigratedError } = await loadStore('supabase');

  mockState.tableHandler = async () => ({
    data: null,
    error: { code: 'PGRST205', message: 'medicine_batches not in schema cache' },
  });
  await assert.rejects(() => loadMedicineBatches(), BatchesNotMigratedError);

  mockState.tableHandler = async () => ({
    data: null,
    error: { code: '42P01', message: 'relation "medicine_batches" does not exist' },
  });
  await assert.rejects(() => loadMedicineBatches(), BatchesNotMigratedError);

  mockState.tableHandler = async () => ({
    data: null,
    error: { code: '42501', message: 'permission denied for table medicine_batches' },
  });
  await assert.rejects(
    () => loadMedicineBatches(),
    (err) => !(err instanceof BatchesNotMigratedError) && /permission denied/.test(err.message)
  );

  // M2: PGRST002 mentioning medicine_batches + schema cache must NOT throw BatchesNotMigratedError
  mockState.tableHandler = async () => ({
    data: null,
    error: {
      code: 'PGRST002',
      message: 'medicine_batches schema cache reload in progress',
    },
  });
  await assert.rejects(
    () => loadMedicineBatches(),
    (err) => !(err instanceof BatchesNotMigratedError) && /schema cache/.test(err.message)
  );
});

test('loadMedicineBatches maps rows and paginates beyond 1000 rows', async () => {
  const { loadMedicineBatches } = await loadStore('supabase');
  let calls = 0;
  mockState.tableHandler = async (ctx) => {
    calls += 1;
    assert.equal(ctx.table, 'medicine_batches');
    if (ctx.rangeBounds[0] === 0) {
      return {
        data: Array.from({ length: 1000 }, (_, i) => ({
          id: `b-${i}`,
          user_id: 'u-1',
          medicine_id: 'med-1',
          batch_number: `BN-${i}`,
          expiry_date: '2027-08-01',
          quantity_received: '10',
          quantity_remaining: '7',
          unit_cost: '2.50',
          selling_price: '4.00',
          supplier_id: null,
          supplier_name: '',
          is_opening_balance: i === 0,
          created_at: '2026-01-01T00:00:00Z',
        })),
        error: null,
      };
    }
    return {
      data: [
        {
          id: 'b-1000',
          user_id: 'u-1',
          medicine_id: 'med-1',
          batch_number: 'BN-1000',
          expiry_date: '2028-01-01',
          quantity_received: 5,
          quantity_remaining: 5,
          unit_cost: 3,
          selling_price: 5,
          supplier_id: 'sup-1',
          supplier_name: 'Acme',
          is_opening_balance: false,
          created_at: '2026-02-01T00:00:00Z',
        },
      ],
      error: null,
    };
  };

  const rows = await loadMedicineBatches('med-1');
  assert.equal(calls, 2);
  assert.equal(rows.length, 1001);
  assert.equal(rows[0].quantity_received, 10);
  assert.equal(rows[0].unit_cost, 2.5);
  assert.equal(rows[0].is_opening_balance, true);
  assert.equal(rows[1000].supplier_id, 'sup-1');
});

test('loadWorkspaceData does not query medicine_batches and tolerates pre-migration rows', async () => {
  const { loadWorkspaceData } = await loadStore('supabase');
  mockState.tableHandler = async (ctx) => {
    assert.notEqual(ctx.table, 'medicine_batches');
    if (ctx.table === 'profiles') {
      return { data: { id: 'u-1', pharmacy_name: 'Test Shop', currency: 'GH¢' }, error: null };
    }
    if (ctx.table === 'medicines') {
      return {
        data: [
          {
            id: 'med-1',
            name: 'Paracetamol',
            generic_name: 'Acetaminophen',
            category: 'Painkiller',
            selling_price: '5.00',
            cost_price: '3.00',
            stock_quantity: 10,
            batch_number: 'BN-1',
            expiry_date: '2027-08-01',
            supplier_id: null,
            requires_prescription: false,
            created_at: '2026-01-01T00:00:00Z',
          },
        ],
        error: null,
      };
    }
    if (ctx.table === 'sales') {
      return {
        data: [
          {
            id: 'sale-1',
            receipt_number: 'PM-20261228-ABCD1234',
            patient_id: null,
            payment_method: 'Cash',
            total_amount: '5.00',
            total_profit: '2.00',
            items_count: 1,
            status: 'completed',
            created_at: '2026-12-28T00:00:00Z',
          },
        ],
        error: null,
      };
    }
    if (ctx.table === 'sale_items') {
      return {
        data: [
          {
            id: 'si-1',
            sale_id: 'sale-1',
            medicine_id: 'med-1',
            medicine_name: 'Paracetamol',
            batch_number: 'BN-1',
            expiry_date: '2027-08-01',
            quantity: 1,
            unit_price: 5,
            unit_cost: 3,
            line_total: 5,
            requires_prescription: false,
          },
        ],
        error: null,
      };
    }
    return { data: [], error: null };
  };

  const ws = await loadWorkspaceData('u-1');
  assert.equal(ws.medicines.length, 1);
  assert.equal(ws.medicines[0].is_archived, false);
  assert.equal(ws.sales[0].items[0].batch_id, null);
});

test('loadStockMovements and loadSaleById preserve batch_id and default missing to null', async () => {
  const { loadStockMovements, loadSaleById } = await loadStore('supabase');
  mockState.tableHandler = async (ctx) => {
    if (ctx.table === 'stock_movements') {
      return {
        data: [
          {
            id: 'sm-1',
            user_id: 'u-1',
            medicine_id: 'med-1',
            batch_id: 'batch-1',
            movement_type: 'sale',
            quantity_before: 10,
            quantity_changed: -1,
            quantity_after: 9,
            created_at: '2026-12-28T00:00:00Z',
          },
          {
            id: 'sm-2',
            user_id: 'u-1',
            medicine_id: 'med-1',
            movement_type: 'initial_stock',
            quantity_before: 0,
            quantity_changed: 10,
            quantity_after: 10,
            created_at: '2026-12-01T00:00:00Z',
          },
        ],
        error: null,
      };
    }
    if (ctx.table === 'sales') {
      return {
        data: {
          id: 'sale-1',
          receipt_number: 'PM-1',
          payment_method: 'Cash',
          total_amount: 5,
          total_profit: 2,
          items_count: 1,
          status: 'completed',
          created_at: '2026-12-28T00:00:00Z',
        },
        error: null,
      };
    }
    if (ctx.table === 'sale_items') {
      return {
        data: [
          {
            id: 'si-1',
            sale_id: 'sale-1',
            medicine_id: 'med-1',
            medicine_name: 'Med',
            batch_number: 'BN-1',
            expiry_date: '2027-01-01',
            batch_id: 'batch-1',
            quantity: 1,
            unit_price: 5,
            unit_cost: 3,
            line_total: 5,
          },
        ],
        error: null,
      };
    }
    return { data: [], error: null };
  };

  const moves = await loadStockMovements();
  assert.equal(moves[0].batch_id, 'batch-1');
  assert.equal(moves[1].batch_id, null);

  const sale = await loadSaleById('sale-1');
  assert.equal(sale.items[0].batch_id, 'batch-1');
});

// ---------------------------------------------------------------------------
// 4. ARCHIVE, RESTORE, SALES & STOCK ADJUSTMENT COMPATIBILITY
// ---------------------------------------------------------------------------

test('archiveMedicine and restoreMedicine preserve RPC params and handle missing RPC cleanly', async () => {
  const { archiveMedicine, restoreMedicine } = await loadStore('supabase');
  mockState.rpcHandler = async (name) => ({
    data: null,
    error: { code: 'PGRST202', message: `Could not find ${name}` },
  });

  await assert.rejects(
    () => archiveMedicine('med-1', 'Discontinued'),
    /Archiving requires the V2\.03\.01 database update/i
  );
  await assert.rejects(
    () => restoreMedicine('med-1'),
    /Restoring requires the V2\.03\.01 database update/i
  );
  assert.deepEqual(mockState.rpcCalls, [
    {
      name: 'archive_medicine',
      params: { p_medicine_id: 'med-1', p_reason: 'Discontinued' },
    },
    { name: 'restore_medicine', params: { p_medicine_id: 'med-1' } },
  ]);

  globalThis.localStorage = createMemoryLocalStorage();
  const localStore = await loadStore('local');
  const med = await localStore.addMedicine(
    { ...baseMedicineInput, name: 'Archive Test Med', stock_quantity: 5 },
    'create_med:archive-local-1'
  );
  await localStore.archiveMedicine(med.id, 'Discontinued');
  let ws = await localStore.loadWorkspaceData('local-pharmacist-1');
  assert.equal(ws.medicines.find((m) => m.id === med.id).is_archived, true);
  await localStore.restoreMedicine(med.id);
  ws = await localStore.loadWorkspaceData('local-pharmacist-1');
  assert.equal(ws.medicines.find((m) => m.id === med.id).is_archived, false);
});

test('completeSale sends exact 8 V2.03.02 params, retries only uq_sales_user_receipt_number, and maps batch_id', async () => {
  const { completeSale } = await loadStore('supabase');
  const seenReceipts = [];
  mockState.rpcHandler = async (name, params) => {
    assert.equal(name, 'complete_sale');
    assert.deepEqual(Object.keys(params).sort(), [
      'p_amount_paid',
      'p_doctor_name',
      'p_idempotency_key',
      'p_items',
      'p_patient_id',
      'p_patient_name',
      'p_payment_method',
      'p_receipt_number',
    ]);
    seenReceipts.push(params.p_receipt_number);
    if (seenReceipts.length === 1) {
      return {
        data: null,
        error: {
          code: '23505',
          message:
            'duplicate key value violates unique constraint "uq_sales_user_receipt_number"',
        },
      };
    }
    return { data: 'sale-99', error: null };
  };
  mockState.tableHandler = async (ctx) => {
    if (ctx.table === 'sales') {
      return {
        data: {
          id: 'sale-99',
          receipt_number: seenReceipts[1],
          patient_id: null,
          patient_name: 'Walk-in Customer',
          payment_method: 'Cash',
          total_amount: 10,
          total_profit: 4,
          items_count: 2,
          status: 'completed',
          created_at: '2026-12-28T00:00:00Z',
        },
        error: null,
      };
    }
    return {
      data: [
        {
          id: 'si-99',
          sale_id: 'sale-99',
          medicine_id: 'med-1',
          medicine_name: 'Paracetamol',
          batch_number: 'BN-1',
          expiry_date: '2027-08-01',
          batch_id: 'batch-1',
          quantity: 2,
          unit_price: 5,
          unit_cost: 3,
          line_total: 10,
        },
      ],
      error: null,
    };
  };

  const sale = await completeSale({
    cart: [
      {
        medicine: {
          id: 'med-1',
          name: 'Paracetamol',
          generic_name: 'Acetaminophen',
          brand: '',
          category: 'Painkiller',
          strength: '500mg',
          selling_price: 5,
          cost_price: 3,
          stock_quantity: 10,
          batch_number: 'BN-1',
          expiry_date: '2027-08-01',
          supplier_id: null,
          supplier_name: '',
          requires_prescription: false,
          created_at: '2026-01-01T00:00:00Z',
        },
        quantity: 2,
        dosage_instruction: '1 tab 3x daily',
      },
    ],
    patientId: null,
    patientName: '',
    doctorName: '',
    paymentMethod: 'Cash',
    amountPaid: 10,
  });

  assert.equal(seenReceipts.length, 2);
  assert.notEqual(seenReceipts[0], seenReceipts[1]);
  assert.equal(sale.items[0].batch_id, 'batch-1');

  // Unrelated 23505 constraint must NOT retry
  mockState.rpcCalls = [];
  mockState.rpcHandler = async () => ({
    data: null,
    error: {
      code: '23505',
      message: 'duplicate key value violates unique constraint "some_other_uq"',
    },
  });
  await assert.rejects(
    () =>
      completeSale({
        cart: [
          {
            medicine: {
              id: 'med-1',
              name: 'Paracetamol',
              generic_name: 'Acetaminophen',
              brand: '',
              category: 'Painkiller',
              strength: '500mg',
              selling_price: 5,
              cost_price: 3,
              stock_quantity: 10,
              batch_number: 'BN-1',
              expiry_date: '2027-08-01',
              supplier_id: null,
              supplier_name: '',
              requires_prescription: false,
              created_at: '2026-01-01T00:00:00Z',
            },
            quantity: 1,
            dosage_instruction: '',
          },
        ],
        patientId: null,
        patientName: '',
        doctorName: '',
        paymentMethod: 'Cash',
        amountPaid: 5,
      }),
    /some_other_uq/
  );
  assert.equal(mockState.rpcCalls.length, 1);
});

test('voidSale and adjustMedicineStock send exact RPC parameters and validate mandatory reason', async () => {
  const { voidSale, adjustMedicineStock } = await loadStore('supabase');
  mockState.rpcHandler = async (name) => {
    if (name === 'void_sale') return { data: '2026-12-28T10:00:00Z', error: null };
    return {
      data: {
        movement_id: 'sm-1',
        medicine_id: 'med-1',
        stock_quantity: 15,
        quantity_before: 10,
        quantity_changed: 5,
        quantity_after: 15,
        duplicate: true,
      },
      error: null,
    };
  };

  const voidedAt = await voidSale('sale-1', 'Customer changed mind');
  assert.equal(voidedAt, '2026-12-28T10:00:00Z');

  await assert.rejects(
    () =>
      adjustMedicineStock({
        medicineId: 'med-1',
        movementType: 'manual_adjustment',
        quantityChange: 5,
        reason: '   \t\n  ',
      }),
    /Please provide a reason for this stock movement\./
  );

  const adj = await adjustMedicineStock({
    medicineId: 'med-1',
    movementType: 'stock_received',
    quantityChange: 5,
    reason: '  New delivery  ',
    notes: '',
    newBatchNumber: 'BN-DEL2',
    newExpiryDate: '2028-09-01',
    idempotencyKey: 'adj:fixed-test-key',
  });
  assert.equal(adj.duplicate, true);
  assert.deepEqual(mockState.rpcCalls, [
    {
      name: 'void_sale',
      params: { p_sale_id: 'sale-1', p_reason: 'Customer changed mind' },
    },
    {
      name: 'adjust_medicine_stock',
      params: {
        p_medicine_id: 'med-1',
        p_movement_type: 'stock_received',
        p_quantity_change: 5,
        p_reason: 'New delivery',
        p_notes: '',
        p_new_batch_number: 'BN-DEL2',
        p_new_expiry_date: '2028-09-01',
        p_idempotency_key: 'adj:fixed-test-key',
      },
    },
  ]);
});

// ---------------------------------------------------------------------------
// 5. FINDING B PERMANENT DELETE SAFETY REGRESSIONS
// ---------------------------------------------------------------------------

test('canAttemptPermanentDelete and blocked messages cover all status/stock states', async () => {
  const { canAttemptPermanentDelete, getPermanentDeleteBlockedMessage } =
    await loadBatchFoundation();
  assert.equal(canAttemptPermanentDelete('unknown', 0), false);
  assert.equal(canAttemptPermanentDelete('missing', 0), false);
  assert.equal(canAttemptPermanentDelete('detected', 1), false);
  assert.equal(canAttemptPermanentDelete('detected', 0), true);

  assert.match(getPermanentDeleteBlockedMessage('missing', 0), /V2\.03\.01.*applied/i);
  assert.match(getPermanentDeleteBlockedMessage('unknown', 0), /could not be confirmed/i);
  assert.match(getPermanentDeleteBlockedMessage('detected', 3), /still has stock/i);
  assert.equal(getPermanentDeleteBlockedMessage('detected', 0), '');
});

test('Finding B: deleteMedicine blocks when V2.03.01 is missing or unknown (never sends DELETE)', async () => {
  const { deleteMedicine } = await loadStore('supabase');

  mockState.tableHandler = async () => ({
    data: null,
    error: { code: 'PGRST205', message: 'medicine_batches not found' },
  });
  await assert.rejects(() => deleteMedicine('med-1'), /V2\.03\.01.*applied/i);
  assert.equal(mockState.fromCalls.some((c) => c.op === 'delete'), false);

  mockState.fromCalls = [];
  mockState.tableHandler = async () => ({
    data: null,
    error: { code: '42501', message: 'permission denied for table medicine_batches' },
  });
  await assert.rejects(() => deleteMedicine('med-1'), /could not be confirmed/i);
  assert.equal(mockState.fromCalls.some((c) => c.op === 'delete'), false);
});

test('Finding B: deleteMedicine blocks positive stock, sales, movements, batches, and query errors', async () => {
  const { deleteMedicine } = await loadStore('supabase');

  const scenarios = [
    {
      name: 'positive stock',
      stockQty: 4,
      saleItems: [],
      movements: [],
      batches: [],
      pattern: /still has stock/i,
    },
    {
      name: 'sale_items history',
      stockQty: 0,
      saleItems: [{ id: 'si-1' }],
      movements: [],
      batches: [],
      pattern: /stock or transaction history/i,
    },
    {
      name: 'stock_movements history',
      stockQty: 0,
      saleItems: [],
      movements: [{ id: 'sm-1' }],
      batches: [],
      pattern: /stock or transaction history/i,
    },
    {
      name: 'non-opening or non-empty batch history',
      stockQty: 0,
      saleItems: [],
      movements: [],
      batches: [{ id: 'b-1' }],
      pattern: /stock or transaction history/i,
    },
    {
      name: 'history lookup error (fail closed)',
      stockQty: 0,
      saleItems: [],
      movements: [],
      batches: [],
      errorTable: 'stock_movements',
      pattern: /Could not verify medicine history/i,
    },
  ];

  for (const s of scenarios) {
    mockState.fromCalls = [];
    mockState.tableHandler = async (ctx) => {
      if (ctx.table === 'medicine_batches' && ctx.orExpr == null) {
        return { data: [], error: null };
      }
      if (ctx.table === s.errorTable) {
        return { data: null, error: { message: 'timeout' } };
      }
      if (ctx.table === 'medicines' && ctx.op === 'select') {
        return { data: { stock_quantity: s.stockQty }, error: null };
      }
      if (ctx.table === 'sale_items') return { data: s.saleItems, error: null };
      if (ctx.table === 'stock_movements') return { data: s.movements, error: null };
      if (ctx.table === 'medicine_batches') return { data: s.batches, error: null };
      return { data: null, error: null };
    };

    await assert.rejects(() => deleteMedicine('med-1'), s.pattern, s.name);
    assert.equal(
      mockState.fromCalls.some((c) => c.op === 'delete'),
      false,
      `${s.name} must never issue DELETE`
    );
  }
});

test('Finding B: deleteMedicine allows unused 0-stock medicine when V2.03.01 is detected and surfaces trigger errors', async () => {
  const { deleteMedicine } = await loadStore('supabase');
  let deleteIssued = false;
  mockState.tableHandler = async (ctx) => {
    if (ctx.table === 'medicine_batches') return { data: [], error: null };
    if (ctx.table === 'medicines' && ctx.op === 'select') {
      return { data: { stock_quantity: 0 }, error: null };
    }
    if (ctx.table === 'sale_items' || ctx.table === 'stock_movements') {
      return { data: [], error: null };
    }
    if (ctx.table === 'medicines' && ctx.op === 'delete') {
      deleteIssued = true;
      return { data: null, error: null };
    }
    return { data: null, error: null };
  };

  await deleteMedicine('med-unused');
  assert.equal(deleteIssued, true);

  // Server trigger error is still surfaced if race inserts history after pre-check
  mockState.tableHandler = async (ctx) => {
    if (ctx.table === 'medicines' && ctx.op === 'select') {
      return { data: { stock_quantity: 0 }, error: null };
    }
    if (ctx.table === 'medicines' && ctx.op === 'delete') {
      return {
        data: null,
        error: {
          message:
            'This medicine has stock or transaction history and cannot be permanently deleted.',
        },
      };
    }
    return { data: [], error: null };
  };
  await assert.rejects(
    () => deleteMedicine('med-race'),
    /cannot be permanently deleted/i
  );
});

test('Finding B & M5: local deleteMedicine protects history and cleans up opening batch on delete', async () => {
  globalThis.localStorage = createMemoryLocalStorage();
  const { addMedicine, deleteMedicine, loadMedicineBatches, loadWorkspaceData } =
    await loadStore('local');
  const unused = await addMedicine(
    { ...baseMedicineInput, name: 'Typo Med', stock_quantity: 0, batch_number: 'BN-T0' },
    'create_med:unused-zero-1'
  );
  const beforeBatches = await loadMedicineBatches(unused.id);
  assert.equal(beforeBatches.length, 1, 'Expected 0-stock opening batch before deletion');

  await deleteMedicine(unused.id);
  let ws = await loadWorkspaceData('local-pharmacist-1');
  assert.equal(ws.medicines.some((m) => m.id === unused.id), false);
  // M5: orphaned 0-stock opening batch must be cleaned up (matching Postgres ON DELETE CASCADE)
  const afterBatches = await loadMedicineBatches(unused.id);
  assert.equal(afterBatches.length, 0);
  const rawDb = JSON.parse(globalThis.localStorage.getItem('pharmamate_pos_local_db_v1'));
  assert.equal(
    (rawDb.medicine_batches ?? []).some((b) => b.medicine_id === unused.id),
    false
  );

  const positive = await addMedicine(
    { ...baseMedicineInput, name: 'Stocked Med', stock_quantity: 3, batch_number: 'BN-S3' },
    'create_med:stocked-three-1'
  );
  await assert.rejects(() => deleteMedicine(positive.id), /still has stock/i);
  ws = await loadWorkspaceData('local-pharmacist-1');
  assert.equal(ws.medicines.some((m) => m.id === positive.id), true);
});

// ---------------------------------------------------------------------------
// 6. STATIC SECURITY & UI WIRING CHECKS
// ---------------------------------------------------------------------------

test('src/ contains no service_role or sb_secret credentials', () => {
  const srcRoot = path.join(repoRoot, 'src');
  const offenders = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
        const content = fs.readFileSync(full, 'utf8');
        if (/service_role|sb_secret_/i.test(content)) {
          offenders.push(path.relative(repoRoot, full));
        }
      }
    }
  }
  walk(srcRoot);
  assert.deepEqual(offenders, []);
});

test('InventoryPage & MedicineBatchesPanel wire H2 lock, M3 loading/error/retry, and M4 restore error handling', () => {
  const invSrc = fs.readFileSync(
    path.join(repoRoot, 'src', 'pages', 'InventoryPage.tsx'),
    'utf8'
  );
  const panelSrc = fs.readFileSync(
    path.join(repoRoot, 'src', 'components', 'MedicineBatchesPanel.tsx'),
    'utf8'
  );
  // Finding B & C / H2
  assert.match(invSrc, /useState<BatchFoundationStatus>\('unknown'\)/);
  assert.match(invSrc, /setBatchStatus\('detected'\)/);
  assert.match(invSrc, /setBatchStatus\('missing'\)/);
  assert.match(invSrc, /checkMedicineDeleteEligibility\(deletingMed\.id\)/);
  assert.match(invSrc, /canAttemptPermanentDelete\(batchStatus, deletingMed\.stock_quantity\)/);
  assert.match(invSrc, /shouldLockBatchFields\(Boolean\(editingMed\), batchStatus\)/);
  assert.match(invSrc, /\{\s*lockBatchFields\s*\}/);
  assert.match(invSrc, /readOnly=\{lockBatchFields\}/);
  assert.match(invSrc, /To add a new batch or expiry date, use/i);
  assert.match(invSrc, /Restock/);

  // M3: loading, error, and retry wiring (never false empty state on batch load failure)
  assert.match(invSrc, /setBatchesLoading\(true\)/);
  assert.match(invSrc, /setBatchesError\(/);
  assert.match(invSrc, /retryLoadBatches/);
  assert.match(invSrc, /loading=\{batchesLoading\}/);
  assert.match(invSrc, /error=\{batchesError\}/);
  assert.match(invSrc, /onRetry=\{retryLoadBatches\}/);
  assert.match(panelSrc, /Loading batch records\.\.\./);
  assert.match(panelSrc, /Could not load batch records:/);
  assert.match(panelSrc, /onClick=\{onRetry\}/);

  // M4: handleRestoreMedicine catches errors and surfaces restoreError banner
  const restoreStart = invSrc.indexOf('const handleRestoreMedicine');
  const restoreEnd = invSrc.indexOf('const findSupplierForMedicine', restoreStart);
  assert.ok(restoreStart > -1 && restoreEnd > restoreStart);
  const restoreBody = invSrc.slice(restoreStart, restoreEnd);
  assert.match(restoreBody, /catch\s*\(/);
  assert.match(restoreBody, /setRestoreError\(/);
  assert.match(invSrc, /\{restoreError &&/);

  // Low-1: lowStockBySupplier excludes archived medicines via activeMedicines
  const lowStockStart = invSrc.indexOf('const lowStockBySupplier = useMemo');
  const lowStockEnd = invSrc.indexOf('const openRestockModal', lowStockStart);
  assert.ok(lowStockStart > -1 && lowStockEnd > lowStockStart);
  const lowStockBody = invSrc.slice(lowStockStart, lowStockEnd);
  assert.match(lowStockBody, /activeMedicines\.filter\(\(m\) => isLowStock\(m\.stock_quantity\)\)/);
  assert.match(lowStockBody, /\[activeMedicines,\s*suppliers\]/);
  assert.equal(/\bmedicines\.filter\(/.test(lowStockBody), false);

  // Low-2: Escape-key handler does not close Archive modal while archiving is true
  const escStart = invSrc.indexOf("if (e.key === 'Escape')");
  const escEnd = invSrc.indexOf('window.removeEventListener', escStart) + 180;
  assert.ok(escStart > -1 && escEnd > escStart);
  const escBody = invSrc.slice(escStart, escEnd);
  assert.match(escBody, /deletingMed && !deleting && !archiving/);
  assert.match(escBody, /\barchiving\b[\s\S]*restockSaving/);
});
