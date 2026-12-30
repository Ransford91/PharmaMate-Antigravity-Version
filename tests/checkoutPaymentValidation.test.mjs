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
test('12. POS cart uses compact horizontal rows, min-h-0 flex-1 scrollable cart list, 100dvh+100vh fallback, pinned summary, and dark-mode parity', () => {
  const posPageSrc = fs.readFileSync(
    path.join(repoRoot, 'src', 'pages', 'PosPage.tsx'),
    'utf8'
  );
  const cartRowSrc = fs.readFileSync(
    path.join(repoRoot, 'src', 'components', 'PosCartItemRow.tsx'),
    'utf8'
  );
  const indexCssSrc = fs.readFileSync(
    path.join(repoRoot, 'src', 'index.css'),
    'utf8'
  );

  // Compact row preserves all required medicine fields, single-line long-name truncation, & optional dosage
  assert.match(cartRowSrc, /item\.medicine\.name/);
  assert.match(cartRowSrc, /formatGHS\(unitPrice\)/);
  assert.match(cartRowSrc, /item\.medicine\.batch_number/);
  assert.match(cartRowSrc, /formatDate\(item\.medicine\.expiry_date\)/);
  assert.match(cartRowSrc, /onUpdateQty\(cartKey, -1\)/);
  assert.match(cartRowSrc, /onUpdateQty\(cartKey, 1\)/);
  assert.match(cartRowSrc, /formatGHS\(lineTotal\)/);
  assert.match(cartRowSrc, /onRemove\(cartKey\)/);
  assert.match(cartRowSrc, /truncate text-\[13px\]/);
  assert.match(cartRowSrc, /title=\{item\.medicine\.name\}/);
  assert.match(cartRowSrc, /aria-expanded=\{dosageOpen\}/);

  // PosPage uses proper min-h-0 flex-1 (no restrictive min-h-[196px] that clips pinned summary)
  assert.match(posPageSrc, /<PosCartItemRow/);
  assert.match(posPageSrc, /data-testid="pos-cart-list"/);
  assert.match(
    posPageSrc,
    /min-h-0 flex-1 space-y-1\.5 overflow-y-auto overscroll-contain scroll-pb-2/
  );
  assert.equal(
    posPageSrc.includes('min-h-[196px]'),
    false,
    'PosPage.tsx must not use restrictive min-h-[196px] on pos-cart-list'
  );

  // Desktop viewport-aware panel (100vh fallback + 100dvh override) & pinned summary (non-clipped on mobile)
  assert.match(posPageSrc, /pos-cart-panel-desktop flex flex-col[\s\S]*lg:sticky lg:top-3 lg:overflow-hidden/);
  assert.match(
    indexCssSrc,
    /@media\s*\(min-width:\s*1024px\)\s*\{\s*\.pos-cart-panel-desktop\s*\{\s*height:\s*calc\(100vh - 1\.5rem\);\s*height:\s*calc\(100dvh - 1\.5rem\);/
  );
  assert.match(posPageSrc, /data-testid="pos-sticky-summary"/);
  assert.match(posPageSrc, /sticky bottom-16 z-10 shrink-0[\s\S]*lg:static/);

  // Responsive grid prevents horizontal overflow and keeps 2-row payment methods + Credit Outstanding
  assert.match(posPageSrc, /min-w-0 space-y-4 lg:col-span-7/);
  assert.match(posPageSrc, /min-w-0 lg:col-span-5/);
  assert.match(posPageSrc, /PRIMARY_PAYMENT_METHODS/);
  assert.match(posPageSrc, /SECONDARY_PAYMENT_METHODS/);
  assert.match(posPageSrc, /Outstanding Balance/);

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

// 13. Runtime POS browsing card selection state: add, increment without duplicates, stock cap, remove, re-add
test('13. POS cart selection helper derives selected quantities, prevents duplicates, enforces stock, and resets on removal', async () => {
  const { pathToFileURL } = await import('node:url');
  const posCartUrl = pathToFileURL(
    path.join(repoRoot, 'src', 'lib', 'posCart.ts')
  ).href;
  const {
    addStandardMedicineToCart,
    getCartKey,
    getCartQuantityByMedicineId,
    removeCartItemByKey,
    updateCartQuantityByKey,
  } = await import(posCartUrl);

  const medA = {
    id: 'med-a',
    name: 'Amoxicillin Capsules 500mg',
    generic_name: 'Amoxicillin',
    brand: 'Kinapharma',
    category: 'Antibiotic',
    strength: '500mg',
    selling_price: 28,
    cost_price: 17,
    stock_quantity: 2,
    batch_number: 'BN-AM209',
    expiry_date: '2029-08-12',
    supplier_id: null,
    supplier_name: '',
    requires_prescription: true,
    created_at: '2026-01-01T00:00:00Z',
  };
  const medB = {
    ...medA,
    id: 'med-b',
    name: 'Paracetamol 500mg',
    generic_name: 'Acetaminophen',
    stock_quantity: 10,
    batch_number: 'BN-PX03',
    requires_prescription: false,
  };

  let cart = [];
  assert.equal(getCartQuantityByMedicineId(cart).get(medA.id) ?? 0, 0);

  // Add medA -> selected with qty 1
  let res = addStandardMedicineToCart(cart, medA);
  assert.equal(res.error, null);
  cart = res.nextCart;
  assert.equal(cart.length, 1);
  assert.equal(getCartQuantityByMedicineId(cart).get(medA.id), 1);

  // Select medA again -> increments existing cart entry without creating a duplicate
  res = addStandardMedicineToCart(cart, medA);
  assert.equal(res.error, null);
  cart = res.nextCart;
  assert.equal(cart.length, 1);
  assert.equal(getCartQuantityByMedicineId(cart).get(medA.id), 2);

  // Select medA a third time -> blocked by stock_quantity (2)
  res = addStandardMedicineToCart(cart, medA);
  assert.match(res.error ?? '', /Only 2 left in stock/i);
  cart = res.nextCart;
  assert.equal(cart.length, 1);
  assert.equal(getCartQuantityByMedicineId(cart).get(medA.id), 2);

  // Add medB -> both distinct entries tracked independently
  res = addStandardMedicineToCart(cart, medB);
  assert.equal(res.error, null);
  cart = res.nextCart;
  assert.equal(cart.length, 2);
  let counts = getCartQuantityByMedicineId(cart);
  assert.equal(counts.get(medA.id), 2);
  assert.equal(counts.get(medB.id), 1);
  assert.equal(counts.get('med-unselected') ?? 0, 0);

  // Increment medB via cart quantity control -> immediately reflects qty 2
  const medBKey = getCartKey({ medicine: medB });
  res = updateCartQuantityByKey(cart, medBKey, 1);
  assert.equal(res.error, null);
  cart = res.nextCart;
  assert.equal(getCartQuantityByMedicineId(cart).get(medB.id), 2);

  // Decrement medB twice -> reaches 0 and is immediately unselected
  cart = updateCartQuantityByKey(cart, medBKey, -1).nextCart;
  assert.equal(getCartQuantityByMedicineId(cart).get(medB.id), 1);
  cart = updateCartQuantityByKey(cart, medBKey, -1).nextCart;
  assert.equal(getCartQuantityByMedicineId(cart).get(medB.id) ?? 0, 0);
  assert.equal(cart.length, 1);

  // Remove medA explicitly -> immediately restores unselected state
  const medAKey = getCartKey({ medicine: medA });
  cart = removeCartItemByKey(cart, medAKey);
  assert.equal(cart.length, 0);
  assert.equal(getCartQuantityByMedicineId(cart).get(medA.id) ?? 0, 0);

  // Re-add medA -> cleanly returns to selected qty 1
  res = addStandardMedicineToCart(cart, medA);
  assert.equal(res.error, null);
  cart = res.nextCart;
  assert.equal(cart.length, 1);
  assert.equal(getCartQuantityByMedicineId(cart).get(medA.id), 1);
});

// 14. POS browsing card selected-in-cart visual distinction (dark navy theme & badges)
test('14. POS medicine browsing cards visually distinguish selected items with subtle teal tint, checkmark Added badge, and cart qty', () => {
  const posPageSrc = fs.readFileSync(
    path.join(repoRoot, 'src', 'pages', 'PosPage.tsx'),
    'utf8'
  );

  // Selected state derived directly from cart state
  assert.match(posPageSrc, /cartQtyByMedicineId = useMemo\(\s*\(\) => getCartQuantityByMedicineId\(cart\),\s*\[cart\]\s*\)/);
  assert.match(posPageSrc, /const qtyInCart = cartQtyByMedicineId\.get\(med\.id\) \?\? 0;/);
  assert.match(posPageSrc, /const inCart = qtyInCart > 0;/);

  // Card accessibility & state attributes
  assert.match(posPageSrc, /data-testid="pos-medicine-card"/);
  assert.match(posPageSrc, /data-in-cart=\{inCart \? 'true' : 'false'\}/);
  assert.match(posPageSrc, /aria-pressed=\{inCart\}/);

  // Selected state uses subtle teal tint + visible teal border (taking precedence over expiring border)
  assert.match(
    posPageSrc,
    /inCart\s*\?\s*'border-teal-600 bg-teal-50\/75 ring-1 ring-teal-500\/25[\s\S]*dark:border-teal-400\/80 dark:bg-teal-950\/55 dark:ring-teal-400\/25/
  );
  // Unselected cards preserve neutral dark navy styling
  assert.match(
    posPageSrc,
    /'border-slate-200 bg-white shadow-sm hover:border-teal-500 hover:shadow-md dark:border-slate-800 dark:bg-slate-900 dark:hover:border-teal-600'/
  );

  // Checkmark "Added" indicator and cart quantity readout
  assert.match(posPageSrc, /data-testid="pos-med-added-badge"/);
  assert.match(posPageSrc, /<Check className="h-3 w-3 stroke-\[2\.75\]" \/>/);
  assert.match(posPageSrc, /data-testid=\{inCart \? 'pos-med-cart-qty' : undefined\}/);
  assert.match(posPageSrc, /\$\{qtyInCart\} in cart/);
});

// 15. Cart panel flex hierarchy & payment summary non-clipping regression guard
test('15. POS cart panel preserves non-clipping flex hierarchy (header -> min-h-0 flex-1 list -> compact controls -> pinned summary)', () => {
  const posPageSrc = fs.readFileSync(
    path.join(repoRoot, 'src', 'pages', 'PosPage.tsx'),
    'utf8'
  );

  const panelIdx = posPageSrc.indexOf('data-testid="pos-cart-panel"');
  const listIdx = posPageSrc.indexOf('data-testid="pos-cart-list"');
  const controlsIdx = posPageSrc.indexOf('data-testid="pos-checkout-controls"');
  const summaryIdx = posPageSrc.indexOf('data-testid="pos-sticky-summary"');

  assert.ok(panelIdx > -1, 'pos-cart-panel must exist');
  assert.ok(listIdx > panelIdx, 'pos-cart-list must come after pos-cart-panel');
  assert.ok(controlsIdx > listIdx, 'pos-checkout-controls must come after pos-cart-list');
  assert.ok(summaryIdx > controlsIdx, 'pos-sticky-summary must come after pos-checkout-controls');

  // Panel must only clip overflow on lg+ (so mobile sticky summary is never broken by overflow-hidden)
  const panelTag = posPageSrc.slice(panelIdx, posPageSrc.indexOf('>', panelIdx) + 1);
  assert.match(panelTag, /lg:overflow-hidden/);
  assert.equal(/\soverflow-hidden/.test(panelTag), false, 'Mobile pos-cart-panel must not set overflow-hidden');

  // Checkout controls stay bounded and compact so cart list keeps generous vertical space
  const controlsTag = posPageSrc.slice(controlsIdx, posPageSrc.indexOf('>', controlsIdx) + 1);
  assert.match(controlsTag, /shrink-0/);
  assert.match(controlsTag, /lg:max-h-\[44%\] lg:overflow-y-auto/);

  // Summary stays shrink-0 (never compressed or clipped) and includes Complete Sale button
  const summaryEndIdx = posPageSrc.indexOf('</button>', summaryIdx);
  assert.ok(summaryEndIdx > summaryIdx, 'Expected Complete Sale button inside pos-sticky-summary');
  const summaryBlock = posPageSrc.slice(summaryIdx, summaryEndIdx + '</button>'.length);
  assert.match(summaryBlock, /shrink-0/);
  assert.match(summaryBlock, /Total Payable/);
  assert.match(summaryBlock, /Complete Sale/);
});
