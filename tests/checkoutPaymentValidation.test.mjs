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

const { parsePaymentAmount, validateCheckoutPayment } = await import(
  '../src/lib/checkoutPayment.ts'
);

const sqlV20302Path = path.join(
  repoRoot,
  'supabase',
  'V2_03_02_checkout_payment_validation.sql'
);
const sqlV20302 = fs.readFileSync(sqlV20302Path, 'utf8');

function setupLocalFixture() {
  globalThis.localStorage = createMemoryLocalStorage();
  const db = {
    users: [{ id: 'local-pharmacist-1', email: 'test@pharmamate.gh', password: 'secret' }],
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
    medicines: [
      {
        id: 'med-88',
        name: 'Augmentin 625mg',
        generic_name: 'Amoxicillin + Clavulanate',
        brand: 'GSK',
        category: 'Antibiotic',
        strength: '625mg',
        selling_price: 44,
        cost_price: 30,
        stock_quantity: 20,
        batch_number: 'BN-AUG88',
        expiry_date: '2029-12-31',
        supplier_id: null,
        supplier_name: '',
        requires_prescription: false,
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
    patients: [
      {
        id: 'pat-1',
        name: 'Ama Mensah',
        phone: '0241112222',
        amount_owed: 0,
        created_at: '2026-12-01T00:00:00Z',
      },
    ],
    sales: [],
    stock_movements: [],
    medicine_batches: [],
    credit_payments: [],
  };
  globalThis.localStorage.setItem('pharmamate_pos_local_db_v1', JSON.stringify(db));
  return db;
}

function readLocalDbSnapshot() {
  return JSON.parse(globalThis.localStorage.getItem('pharmamate_pos_local_db_v1'));
}

function makeCart88(db) {
  return [
    {
      medicine: db.medicines[0],
      quantity: 2, // 2 x GH¢44.00 = GH¢88.00
      dosage_instruction: '',
    },
  ];
}

// 1. GH₵88 total, GH₵88 paid, Cash — PASS
test('1. GH₵88 total, GH₵88 paid, Cash — PASS', async () => {
  const check = validateCheckoutPayment({
    totalPayable: 88,
    paymentMethod: 'Cash',
    amountPaid: 88,
  });
  assert.equal(check.valid, true);
  assert.equal(check.normalizedAmountPaid, 88);
  assert.equal(check.outstandingBalance, 0);

  const db = setupLocalFixture();
  const store = await loadStore('local');
  const sale = await store.completeSale({
    cart: makeCart88(db),
    patientId: null,
    patientName: 'Walk-in Customer',
    doctorName: '',
    paymentMethod: 'Cash',
    amountPaid: 88,
    idempotencyKey: 'sale:cash-exact-88',
  });

  assert.equal(sale.total_amount, 88);
  assert.equal(sale.credit_paid, 88);
  assert.equal(sale.is_credit, false);
  const after = readLocalDbSnapshot();
  assert.equal(after.medicines[0].stock_quantity, 18);
  assert.equal(after.sales.length, 1);
  assert.equal(after.patients[0].amount_owed, 0);
});

// 2. GH₵88 total, GH₵80 paid, Cash (and MoMo/Telecel/Card) — REJECT
test('2. GH₵88 total, GH₵80 paid, Cash/MoMo/Telecel/Card — REJECT', async () => {
  for (const method of ['Cash', 'MTN MoMo', 'Telecel Cash', 'Card']) {
    const check = validateCheckoutPayment({
      totalPayable: 88,
      paymentMethod: method,
      amountPaid: 80,
    });
    assert.equal(check.valid, false);
    assert.match(check.errorMessage, /underpayment|short by/i);
  }

  const db = setupLocalFixture();
  const store = await loadStore('local');
  await assert.rejects(
    () =>
      store.completeSale({
        cart: makeCart88(db),
        patientId: null,
        patientName: 'Walk-in Customer',
        doctorName: '',
        paymentMethod: 'Cash',
        amountPaid: 80,
      }),
    /underpayment|short by/i
  );

  // Also ensure Supabase RPC is never invoked on client-side underpayment
  const supaStore = await loadStore('supabase');
  await assert.rejects(
    () =>
      supaStore.completeSale({
        cart: makeCart88(db),
        patientId: null,
        patientName: 'Walk-in Customer',
        doctorName: '',
        paymentMethod: 'Cash',
        amountPaid: 80,
      }),
    /underpayment|short by/i
  );
  assert.equal(mockState.rpcCalls.length, 0);
});

// 3. GH₵88 total, GH₵90 paid, Cash (and MoMo/Telecel/Card) — REJECT
test('3. GH₵88 total, GH₵90 paid, Cash/MoMo/Telecel/Card — REJECT', async () => {
  for (const method of ['Cash', 'MTN MoMo', 'Telecel Cash', 'Card']) {
    const check = validateCheckoutPayment({
      totalPayable: 88,
      paymentMethod: method,
      amountPaid: 90,
    });
    assert.equal(check.valid, false);
    assert.match(check.errorMessage, /overpayment|exceeds total/i);
  }

  const db = setupLocalFixture();
  const store = await loadStore('local');
  await assert.rejects(
    () =>
      store.completeSale({
        cart: makeCart88(db),
        patientId: null,
        patientName: 'Walk-in Customer',
        doctorName: '',
        paymentMethod: 'Cash',
        amountPaid: 90,
      }),
    /overpayment|exceeds total/i
  );
});

// 4. GH₵88 total, GH₵80 paid, Credit — ACCEPT with GH₵8 outstanding
test('4. GH₵88 total, GH₵80 paid, Credit — ACCEPT with GH₵8 outstanding', async () => {
  const check = validateCheckoutPayment({
    totalPayable: 88,
    paymentMethod: 'Credit',
    amountPaid: 80,
    hasCustomer: true,
  });
  assert.equal(check.valid, true);
  assert.equal(check.normalizedAmountPaid, 80);
  assert.equal(check.outstandingBalance, 8);

  const db = setupLocalFixture();
  const store = await loadStore('local');
  const sale = await store.completeSale({
    cart: makeCart88(db),
    patientId: 'pat-1',
    patientName: 'Ama Mensah',
    doctorName: '',
    paymentMethod: 'Credit',
    amountPaid: 80,
    idempotencyKey: 'sale:credit-partial-80',
  });

  assert.equal(sale.is_credit, true);
  assert.equal(sale.total_amount, 88);
  assert.equal(sale.credit_paid, 80);

  const after = readLocalDbSnapshot();
  assert.equal(after.medicines[0].stock_quantity, 18);
  assert.equal(after.patients[0].amount_owed, 8);
  assert.equal(after.credit_payments.length, 1);
  assert.equal(after.credit_payments[0].payment_type, 'initial_credit_payment');
  assert.equal(after.credit_payments[0].amount, 80);
  assert.equal(after.credit_payments[0].sale_id, sale.id);
});

// 5. GH₵88 total, GH₵88 paid, Credit — ACCEPT with zero outstanding
test('5. GH₵88 total, GH₵88 paid, Credit — ACCEPT with zero outstanding', async () => {
  const check = validateCheckoutPayment({
    totalPayable: 88,
    paymentMethod: 'Credit',
    amountPaid: 88,
    hasCustomer: true,
  });
  assert.equal(check.valid, true);
  assert.equal(check.outstandingBalance, 0);

  const db = setupLocalFixture();
  const store = await loadStore('local');
  const sale = await store.completeSale({
    cart: makeCart88(db),
    patientId: 'pat-1',
    patientName: 'Ama Mensah',
    doctorName: '',
    paymentMethod: 'Credit',
    amountPaid: 88,
    idempotencyKey: 'sale:credit-full-88',
  });

  assert.equal(sale.is_credit, true);
  assert.equal(sale.total_amount, 88);
  assert.equal(sale.credit_paid, 88);

  const after = readLocalDbSnapshot();
  assert.equal(after.patients[0].amount_owed, 0);
  assert.equal(after.credit_payments.length, 1);
  assert.equal(after.credit_payments[0].amount, 88);
});

// 6. GH₵88 total, GH₵90 paid, Credit — REJECT
test('6. GH₵88 total, GH₵90 paid, Credit — REJECT', async () => {
  const check = validateCheckoutPayment({
    totalPayable: 88,
    paymentMethod: 'Credit',
    amountPaid: 90,
    hasCustomer: true,
  });
  assert.equal(check.valid, false);
  assert.match(check.errorMessage, /cannot exceed/i);

  const db = setupLocalFixture();
  const store = await loadStore('local');
  await assert.rejects(
    () =>
      store.completeSale({
        cart: makeCart88(db),
        patientId: 'pat-1',
        patientName: 'Ama Mensah',
        doctorName: '',
        paymentMethod: 'Credit',
        amountPaid: 90,
      }),
    /cannot exceed/i
  );

  // Negative & >2 decimal places also rejected
  assert.equal(parsePaymentAmount(-5), null);
  assert.equal(parsePaymentAmount('88.005'), null);
});

// 7. Credit sale without a customer — REJECT
test('7. Credit sale without a customer — REJECT', async () => {
  const check = validateCheckoutPayment({
    totalPayable: 88,
    paymentMethod: 'Credit',
    amountPaid: 80,
    hasCustomer: false,
  });
  assert.equal(check.valid, false);
  assert.match(check.errorMessage, /customer/i);

  const db = setupLocalFixture();
  const store = await loadStore('local');
  await assert.rejects(
    () =>
      store.completeSale({
        cart: makeCart88(db),
        patientId: null,
        patientName: '',
        doctorName: '',
        paymentMethod: 'Credit',
        amountPaid: 80,
      }),
    /customer/i
  );
});

// 8. Failed checkout must not deduct stock or create incomplete sale records
test('8. Failed checkout must not deduct stock, create sales, or alter credit balance', async () => {
  const db = setupLocalFixture();
  const store = await loadStore('local');

  // Underpayment on Cash
  await assert.rejects(() =>
    store.completeSale({
      cart: makeCart88(db),
      patientId: null,
      patientName: 'Walk-in Customer',
      doctorName: '',
      paymentMethod: 'Cash',
      amountPaid: 80,
    })
  );

  // Overpayment on Credit
  await assert.rejects(() =>
    store.completeSale({
      cart: makeCart88(db),
      patientId: 'pat-1',
      patientName: 'Ama Mensah',
      doctorName: '',
      paymentMethod: 'Credit',
      amountPaid: 90,
    })
  );

  // Missing customer on Credit
  await assert.rejects(() =>
    store.completeSale({
      cart: makeCart88(db),
      patientId: null,
      patientName: '',
      doctorName: '',
      paymentMethod: 'Credit',
      amountPaid: 50,
    })
  );

  const after = readLocalDbSnapshot();
  assert.equal(after.medicines[0].stock_quantity, 20, 'Stock must remain untouched');
  assert.equal(after.sales.length, 0, 'No incomplete sales may be created');
  assert.equal(after.stock_movements.length, 0, 'No stock movements may be created');
  assert.equal(after.credit_payments.length, 0, 'No credit payments may be created');
  assert.equal(after.patients[0].amount_owed, 0, 'Patient debt must remain 0');
});

// 9. Duplicate submission must not create duplicate sales or credit entries
test('9. Duplicate submission with same idempotencyKey does not duplicate sale, stock deduction, or credit balance', async () => {
  const db = setupLocalFixture();
  const store = await loadStore('local');

  const payload = {
    cart: makeCart88(db),
    patientId: 'pat-1',
    patientName: 'Ama Mensah',
    doctorName: '',
    paymentMethod: 'Credit',
    amountPaid: 80,
    idempotencyKey: 'sale:dup-guard-001',
  };

  const first = await store.completeSale(payload);
  const second = await store.completeSale(payload);

  assert.equal(second.id, first.id);
  const after = readLocalDbSnapshot();
  assert.equal(after.sales.length, 1, 'Must not create a second sale');
  assert.equal(after.medicines[0].stock_quantity, 18, 'Must deduct stock only once');
  assert.equal(after.patients[0].amount_owed, 8, 'Must add GH¢8 debt only once');
  assert.equal(after.credit_payments.length, 1, 'Must record initial credit payment only once');

  // Reusing the same idempotency key for a different amount must be rejected
  await assert.rejects(
    () => store.completeSale({ ...payload, amountPaid: 50 }),
    /idempotency key conflict/i
  );
});

// 10. Subsequent credit repayment must correctly reduce outstanding debt (and reject overpayment)
test('10. Subsequent credit repayment reduces outstanding debt accurately, prevents overpayment, and is idempotent', async () => {
  const db = setupLocalFixture();
  const store = await loadStore('local');

  // Credit sale: GH¢88 total, GH¢80 initial paid -> GH¢8 outstanding
  await store.completeSale({
    cart: makeCart88(db),
    patientId: 'pat-1',
    patientName: 'Ama Mensah',
    doctorName: '',
    paymentMethod: 'Credit',
    amountPaid: 80,
    idempotencyKey: 'sale:repay-flow-1',
  });

  // Overpayment on repayment (GH¢10 against GH¢8 owed) -> REJECT
  await assert.rejects(
    () => store.recordPatientPayment('pat-1', 10, 'repay:over-10'),
    /exceeds customer outstanding balance/i
  );

  // Partial repayment GH¢5 -> GH¢3 remaining
  const afterPartial = await store.recordPatientPayment('pat-1', 5, 'repay:part-5');
  assert.equal(afterPartial, 3);

  // Duplicate retry of same partial repayment key -> still GH¢3 remaining, no double deduction
  const afterDupRetry = await store.recordPatientPayment('pat-1', 5, 'repay:part-5');
  assert.equal(afterDupRetry, 3);

  // Final repayment GH¢3 -> GH¢0 remaining (never negative)
  const afterFinal = await store.recordPatientPayment('pat-1', 3, 'repay:final-3');
  assert.equal(afterFinal, 0);

  const snapshot = readLocalDbSnapshot();
  assert.equal(snapshot.patients[0].amount_owed, 0);
  assert.equal(snapshot.sales[0].credit_paid, 88);
  assert.equal(snapshot.credit_payments.length, 3); // 1 initial (80) + 2 repayments (5, 3)
  assert.equal(
    snapshot.credit_payments.reduce((sum, p) => sum + p.amount, 0),
    88
  );

  // Further repayment when balance is 0 -> REJECT
  await assert.rejects(
    () => store.recordPatientPayment('pat-1', 1, 'repay:zero-bal'),
    /no outstanding credit balance/i
  );
});

// 11. Static SQL migration verification for V2_03_02_checkout_payment_validation.sql
test('11. V2_03_02 SQL enforces server-side payment validation, idempotency, credit_payments RLS, and post-migration guards', () => {
  assert.match(sqlV20302, /^begin;$/m);
  assert.match(sqlV20302, /^commit;$/m);
  assert.match(sqlV20302, /drop function if exists public\.complete_sale\(text, uuid, text, text, text, jsonb\);/i);
  assert.match(sqlV20302, /drop function if exists public\.record_credit_payment\(uuid, numeric\);/i);
  assert.match(sqlV20302, /create table if not exists public\.credit_payments/i);
  assert.match(sqlV20302, /chk_sales_credit_paid_lte_total/i);
  assert.match(sqlV20302, /uq_sales_user_idempotency/i);
  assert.match(sqlV20302, /uq_credit_payments_user_idempotency/i);
  assert.match(sqlV20302, /Underpayment rejected:/i);
  assert.match(sqlV20302, /Overpayment rejected:/i);
  assert.match(sqlV20302, /cannot exceed the sale total/i);
  assert.match(sqlV20302, /pg_advisory_xact_lock/i);
  assert.match(sqlV20302, /revoke all on table public\.credit_payments from public, anon, authenticated;/i);
  assert.match(sqlV20302, /grant select on table public\.credit_payments to authenticated;/i);
  assert.match(sqlV20302, /alter table public\.credit_payments enable row level security;/i);
  assert.match(sqlV20302, /V2\.03\.02 aborted:/i);
});

// 12. POS compact horizontal cart & responsive layout verification
test('12. POS cart uses compact horizontal rows, independently scrollable cart list, pinned summary, and dark-mode parity', () => {
  const posPageSrc = fs.readFileSync(
    path.join(repoRoot, 'src', 'pages', 'PosPage.tsx'),
    'utf8'
  );
  const cartRowSrc = fs.readFileSync(
    path.join(repoRoot, 'src', 'components', 'PosCartItemRow.tsx'),
    'utf8'
  );

  // Compact row preserves all required medicine fields & collapsible dosage
  assert.match(cartRowSrc, /item\.medicine\.name/);
  assert.match(cartRowSrc, /formatGHS\(unitPrice\)/);
  assert.match(cartRowSrc, /item\.medicine\.batch_number/);
  assert.match(cartRowSrc, /formatDate\(item\.medicine\.expiry_date\)/);
  assert.match(cartRowSrc, /onUpdateQty\(cartKey, -1\)/);
  assert.match(cartRowSrc, /onUpdateQty\(cartKey, 1\)/);
  assert.match(cartRowSrc, /formatGHS\(lineTotal\)/);
  assert.match(cartRowSrc, /onRemove\(cartKey\)/);
  assert.match(cartRowSrc, /line-clamp-2 break-words/);
  assert.match(cartRowSrc, /title=\{item\.medicine\.name\}/);
  assert.match(cartRowSrc, /aria-expanded=\{dosageOpen\}/);

  // PosPage wires PosCartItemRow inside an independently scrollable list with guaranteed height
  assert.match(posPageSrc, /<PosCartItemRow/);
  assert.match(posPageSrc, /data-testid="pos-cart-list"/);
  assert.match(posPageSrc, /min-h-\[196px\] flex-1 space-y-1\.5 overflow-y-auto overscroll-contain/);

  // Desktop viewport-fitted panel & pinned summary (and non-clipped sticky on mobile)
  assert.match(posPageSrc, /lg:sticky lg:top-4 lg:h-\[calc\(100vh-2rem\)\] lg:overflow-hidden/);
  assert.match(posPageSrc, /data-testid="pos-sticky-summary"/);
  assert.match(posPageSrc, /sticky bottom-16 z-10 shrink-0[\s\S]*lg:static/);

  // Responsive grid prevents horizontal overflow and keeps 2-row payment methods
  assert.match(posPageSrc, /min-w-0 space-y-4 lg:col-span-7/);
  assert.match(posPageSrc, /min-w-0 lg:col-span-5/);
  assert.match(posPageSrc, /PRIMARY_PAYMENT_METHODS/);
  assert.match(posPageSrc, /SECONDARY_PAYMENT_METHODS/);

  // Dark-mode regression guard: zero unmatched focus:bg-white
  for (const [label, src] of [
    ['PosPage.tsx', posPageSrc],
    ['PosCartItemRow.tsx', cartRowSrc],
  ]) {
    const lines = src.split(/\r?\n/);
    const unmatched = lines.filter(
      (line) => line.includes('focus:bg-white') && !line.includes('dark:focus:bg-')
    );
    assert.equal(unmatched.length, 0, `${label} must have zero unmatched focus:bg-white`);
  }
});
