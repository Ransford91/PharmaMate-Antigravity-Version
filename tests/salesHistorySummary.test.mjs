import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// Allow Node's native TypeScript runner to resolve extensionless local imports inside src/lib/
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier === './format' || specifier === './breakBulk') &&
      context.parentURL &&
      context.parentURL.includes('/src/lib/')
    ) {
      return {
        url: pathToFileURL(
          path.join(rootDir, 'src', 'lib', `${specifier.slice(2)}.ts`)
        ).href,
        shortCircuit: true,
      };
    }
    if (
      specifier === '../types' &&
      context.parentURL &&
      context.parentURL.includes('/src/lib/')
    ) {
      return {
        url: pathToFileURL(path.join(rootDir, 'src', 'types', 'index.ts')).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const {
  buildDailyMedicineSummary,
  buildTransactionMedicineSummary,
  filterSalesHistory,
  formatSaleItemMedicineLabel,
  formatUnitsLabel,
  getLocalDateBounds,
  isIsoWithinLocalDate,
  matchesMedicineSearch,
  paginateItems,
  shiftLocalDateString,
} = await import('../src/lib/salesAnalytics.ts');

function readSrc(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

function makeLocalIso(year, month, day, hour = 10, minute = 0, second = 0) {
  return new Date(year, month - 1, day, hour, minute, second, 0).toISOString();
}

function makeItem(overrides = {}) {
  const qty = overrides.quantity ?? 1;
  const unitPrice = overrides.unit_price ?? 12;
  return {
    id: overrides.id ?? `si_${Math.random().toString(36).slice(2, 10)}`,
    sale_id: overrides.sale_id ?? 'sale-1',
    medicine_id: 'medicine_id' in overrides ? overrides.medicine_id : 'med-para',
    medicine_name: overrides.medicine_name ?? 'Paracetamol',
    generic_name: overrides.generic_name ?? 'Paracetamol',
    strength: overrides.strength ?? '500mg',
    batch_number: overrides.batch_number ?? 'BN-001',
    expiry_date: overrides.expiry_date ?? '2027-12-31',
    batch_id: 'batch_id' in overrides ? overrides.batch_id : 'batch-1',
    dosage_instruction: overrides.dosage_instruction ?? '',
    quantity: qty,
    unit_price: unitPrice,
    unit_cost: overrides.unit_cost ?? 7,
    line_total: overrides.line_total ?? Math.round(qty * unitPrice * 100) / 100,
    requires_prescription: overrides.requires_prescription ?? false,
  };
}

function makeSale(overrides = {}) {
  const id = overrides.id ?? `sale_${Math.random().toString(36).slice(2, 10)}`;
  const items = (overrides.items ?? [makeItem({ sale_id: id })]).map((it) => ({
    ...it,
    sale_id: id,
  }));
  const totalAmount =
    overrides.total_amount ??
    Math.round(items.reduce((s, i) => s + i.line_total, 0) * 100) / 100;
  const isCredit = overrides.is_credit ?? overrides.payment_method === 'Credit';

  return {
    id,
    receipt_number: overrides.receipt_number ?? `PM-TEST-${id.slice(-6)}`,
    patient_id: overrides.patient_id ?? null,
    patient_name: overrides.patient_name ?? 'Walk-in Customer',
    doctor_name: overrides.doctor_name ?? '',
    payment_method: overrides.payment_method ?? (isCredit ? 'Credit' : 'Cash'),
    is_credit: isCredit,
    credit_paid: overrides.credit_paid ?? (isCredit ? 0 : totalAmount),
    total_amount: totalAmount,
    total_profit: overrides.total_profit ?? 5,
    items_count: items.reduce((s, i) => s + i.quantity, 0),
    status: overrides.status ?? 'completed',
    void_reason: overrides.void_reason ?? '',
    voided_at: overrides.voided_at ?? null,
    created_at: overrides.created_at ?? makeLocalIso(2026, 12, 29, 10, 15),
    items,
  };
}

// 1. Single-medicine sale display
test('1. Single-medicine sale display formats medicine name, strength without duplication, and unit label', () => {
  const sale = makeSale({
    items: [
      makeItem({
        id: 'si-1',
        medicine_name: 'Paracetamol',
        strength: '500mg',
        quantity: 2,
        unit_price: 12,
      }),
    ],
  });

  const summary = buildTransactionMedicineSummary(sale);
  assert.equal(summary.isMultiItem, false);
  assert.equal(summary.additionalCount, 0);
  assert.equal(summary.primary?.label, 'Paracetamol 500mg');
  assert.equal(summary.primary?.quantity, 2);
  assert.equal(formatUnitsLabel(summary.primary.quantity), '2 units');
  assert.equal(formatUnitsLabel(1), '1 unit');

  // Avoid duplicate strength suffix when already included in medicine_name
  assert.equal(
    formatSaleItemMedicineLabel({ medicine_name: 'Paracetamol 500mg Tabs', strength: '500mg' }),
    'Paracetamol 500mg Tabs'
  );
  // Missing / deleted medicine name fallback
  assert.equal(
    formatSaleItemMedicineLabel({ medicine_name: '   ', strength: '' }),
    'Unknown Medicine'
  );
});

// 2. Multiple-medicine sale display
test('2. Multiple-medicine sale display shows primary item, + N more items count, and consolidates FEFO batches', () => {
  const sale = makeSale({
    items: [
      makeItem({ id: 'si-a', medicine_id: 'med-1', medicine_name: 'Paracetamol', strength: '500mg', quantity: 2, line_total: 24 }),
      makeItem({ id: 'si-b', medicine_id: 'med-2', medicine_name: 'Biko', strength: '500mg', quantity: 1, line_total: 10 }),
      makeItem({ id: 'si-c', medicine_id: 'med-3', medicine_name: 'Vitamin C Syrup', strength: '100ml', quantity: 3, line_total: 75 }),
      makeItem({ id: 'si-d', medicine_id: 'med-4', medicine_name: 'Amoxicillin', strength: '500mg', quantity: 1, line_total: 32 }),
    ],
  });

  const summary = buildTransactionMedicineSummary(sale);
  assert.equal(summary.isMultiItem, true);
  assert.equal(summary.primary?.label, 'Paracetamol 500mg');
  assert.equal(summary.primary?.quantity, 2);
  assert.equal(summary.additionalCount, 3);
  assert.equal(summary.items.length, 4);
  assert.equal(summary.totalUnits, 7);

  // Single medicine split across 2 FEFO batches stays consolidated as 1 medicine with summed qty
  const splitBatchSale = makeSale({
    items: [
      makeItem({ id: 'si-f1', medicine_id: 'med-1', medicine_name: 'Paracetamol', strength: '500mg', batch_id: 'b1', batch_number: 'BN-A', quantity: 3, line_total: 36 }),
      makeItem({ id: 'si-f2', medicine_id: 'med-1', medicine_name: 'Paracetamol', strength: '500mg', batch_id: 'b2', batch_number: 'BN-B', quantity: 2, line_total: 24 }),
    ],
  });
  const splitSummary = buildTransactionMedicineSummary(splitBatchSale);
  assert.equal(splitSummary.isMultiItem, false);
  assert.equal(splitSummary.additionalCount, 0);
  assert.equal(splitSummary.primary?.quantity, 5);
  assert.equal(splitSummary.primary?.lineTotal, 60);
  assert.deepEqual(splitSummary.primary?.batchNumbers, ['BN-A', 'BN-B']);
});

// 3. Same medicine sold in 100 separate transactions
test('3. Same medicine sold in 100 separate transactions aggregates exact count, units, and revenue', () => {
  const sales = Array.from({ length: 100 }, (_, i) =>
    makeSale({
      id: `sale-100-${i}`,
      created_at: makeLocalIso(2026, 12, 29, 8 + Math.floor(i / 15), i % 60),
      items: [
        makeItem({
          id: `si-100-${i}`,
          medicine_id: 'med-para',
          medicine_name: 'Paracetamol',
          strength: '500mg',
          quantity: 3,
          unit_price: 12,
          line_total: 36,
        }),
      ],
    })
  );

  const daily = buildDailyMedicineSummary(sales, '2026-12-29');
  assert.equal(daily.completedTransactions, 100);
  assert.equal(daily.distinctMedicinesSold, 1);
  assert.equal(daily.totalUnitsSold, 300);
  assert.equal(daily.totalRevenue, 3600);
  assert.equal(daily.rows[0].medicineName, 'Paracetamol 500mg');
  assert.equal(daily.rows[0].transactionCount, 100);
  assert.equal(daily.rows[0].quantitySold, 300);
  assert.equal(daily.rows[0].salesRevenue, 3600);
});

// 4, 5, 6, 7. Daily grouping across batches, distinct tx counts, quantity & revenue reconciliation, sort order
test('4-7. Daily summary groups multi-batch & deleted medicines, counts distinct transactions, reconciles totals, sorts by quantity DESC', () => {
  const sharedItem = makeItem({
    id: 'si-dup-guard',
    medicine_id: 'med-biko',
    medicine_name: 'Biko',
    strength: '500mg',
    batch_id: 'b-biko-1',
    batch_number: 'BK-01',
    quantity: 5,
    unit_price: 10,
    line_total: 50,
  });

  const sales = [
    // Multi-batch FEFO sale of Paracetamol (2 sale_items for same medicine in 1 transaction -> 1 tx!)
    makeSale({
      id: 'sale-1',
      created_at: makeLocalIso(2026, 12, 29, 9, 0),
      items: [
        makeItem({ id: 'si-1', medicine_id: 'med-para', medicine_name: 'Paracetamol', strength: '500mg', batch_id: 'b-p1', batch_number: 'P1', quantity: 4, unit_price: 12, line_total: 48 }),
        makeItem({ id: 'si-2', medicine_id: 'med-para', medicine_name: 'Paracetamol', strength: '500mg', batch_id: 'b-p2', batch_number: 'P2', quantity: 6, unit_price: 12, line_total: 72 }),
      ],
    }),
    // Multi-item sale with Paracetamol + Biko (plus duplicate sale_item id to prove no double-counting)
    makeSale({
      id: 'sale-2',
      created_at: makeLocalIso(2026, 12, 29, 11, 0),
      items: [
        makeItem({ id: 'si-3', medicine_id: 'med-para', medicine_name: 'Paracetamol', strength: '500mg', batch_id: 'b-p2', batch_number: 'P2', quantity: 2, unit_price: 12, line_total: 24 }),
        sharedItem,
        { ...sharedItem }, // duplicate item id must NOT be counted twice
      ],
    }),
    // Deleted medicine (medicine_id = null) across 2 transactions grouped by historical label
    makeSale({
      id: 'sale-3',
      created_at: makeLocalIso(2026, 12, 29, 13, 0),
      items: [
        makeItem({ id: 'si-4', medicine_id: null, medicine_name: 'Legacy Syrup', strength: '100ml', batch_id: null, quantity: 3, unit_price: 15.5, line_total: 46.5 }),
      ],
    }),
    makeSale({
      id: 'sale-4',
      created_at: makeLocalIso(2026, 12, 29, 14, 0),
      items: [
        makeItem({ id: 'si-5', medicine_id: null, medicine_name: 'Legacy Syrup', strength: '100ml', batch_id: null, quantity: 4, unit_price: 15.5, line_total: 62 }),
      ],
    }),
  ];

  const daily = buildDailyMedicineSummary(sales, '2026-12-29');
  assert.equal(daily.completedTransactions, 4);
  assert.equal(daily.distinctMedicinesSold, 3);

  // Sorted by quantitySold DESC: Paracetamol (12) -> Legacy Syrup (7) -> Biko (5)
  assert.deepEqual(
    daily.rows.map((r) => ({ name: r.medicineName, tx: r.transactionCount, qty: r.quantitySold, rev: r.salesRevenue, batches: r.batchCount })),
    [
      { name: 'Paracetamol 500mg', tx: 2, qty: 12, rev: 144, batches: 2 },
      { name: 'Legacy Syrup 100ml', tx: 2, qty: 7, rev: 108.5, batches: 1 },
      { name: 'Biko 500mg', tx: 1, qty: 5, rev: 50, batches: 1 },
    ]
  );

  // Reconciled totals
  assert.equal(daily.totalUnitsSold, 12 + 7 + 5);
  assert.equal(daily.totalRevenue, 302.5);
});

// 8 & 9. Exclusion of canceled/voided sales and inclusion of completed credit sales
test('8-9. Daily summary excludes voided sales and includes completed credit sales while distinguishing gross vs collected', () => {
  const sales = [
    makeSale({
      id: 'sale-cash',
      payment_method: 'Cash',
      is_credit: false,
      created_at: makeLocalIso(2026, 12, 29, 9, 0),
      items: [makeItem({ id: 'si-c1', medicine_id: 'med-1', medicine_name: 'Paracetamol', strength: '500mg', quantity: 2, unit_price: 12, line_total: 24 })],
    }),
    makeSale({
      id: 'sale-momo',
      payment_method: 'MTN MoMo',
      is_credit: false,
      created_at: makeLocalIso(2026, 12, 29, 10, 0),
      items: [makeItem({ id: 'si-m1', medicine_id: 'med-1', medicine_name: 'Paracetamol', strength: '500mg', quantity: 3, unit_price: 12, line_total: 36 })],
    }),
    makeSale({
      id: 'sale-credit',
      payment_method: 'Credit',
      is_credit: true,
      credit_paid: 20,
      created_at: makeLocalIso(2026, 12, 29, 11, 0),
      items: [makeItem({ id: 'si-cr1', medicine_id: 'med-2', medicine_name: 'Amoxicillin', strength: '500mg', quantity: 2, unit_price: 30, line_total: 60 })],
    }),
    makeSale({
      id: 'sale-voided',
      payment_method: 'Cash',
      status: 'voided',
      void_reason: 'Wrong item',
      created_at: makeLocalIso(2026, 12, 29, 12, 0),
      items: [makeItem({ id: 'si-v1', medicine_id: 'med-1', medicine_name: 'Paracetamol', strength: '500mg', quantity: 50, unit_price: 12, line_total: 600 })],
    }),
  ];

  const daily = buildDailyMedicineSummary(sales, '2026-12-29');
  assert.equal(daily.completedTransactions, 3);
  assert.equal(daily.voidedTransactions, 1);
  assert.equal(daily.totalUnitsSold, 7); // 2 + 3 + 2 (voided 50 excluded)
  assert.equal(daily.totalRevenue, 120); // 24 + 36 + 60 (voided 600 excluded)
  assert.equal(daily.grossSales, 120);
  assert.equal(daily.collectedNonCredit, 60); // Cash 24 + MoMo 36
  assert.equal(daily.creditSalesTotal, 60);
  assert.equal(daily.creditCollected, 20);
  assert.equal(daily.collectedTotal, 80); // 60 + 20
  assert.equal(daily.creditUnpaid, 40); // 60 - 20
});

// 10. Medicine search across multi-item sales + combined filters + pagination
test('10. Medicine search matches any item in multi-item sales case-insensitively and combines with date, payment, and pagination', () => {
  const refNow = new Date(2026, 11, 29, 15, 0, 0);
  const saleMulti = makeSale({
    id: 'sale-multi',
    payment_method: 'MTN MoMo',
    created_at: makeLocalIso(2026, 12, 29, 11, 0),
    items: [
      makeItem({ id: 's-m-1', medicine_id: 'm1', medicine_name: 'Paracetamol', strength: '500mg', quantity: 1 }),
      makeItem({ id: 's-m-2', medicine_id: 'm2', medicine_name: 'Cetirizine Allergy Tabs', generic_name: 'Cetirizine', strength: '10mg', quantity: 2 }),
    ],
  });
  const saleCash = makeSale({
    id: 'sale-cash',
    payment_method: 'Cash',
    created_at: makeLocalIso(2026, 12, 29, 10, 0),
    items: [
      makeItem({ id: 's-c-1', medicine_id: 'm3', medicine_name: 'Biko', strength: '500mg', quantity: 4 }),
    ],
  });
  const saleLastMonth = makeSale({
    id: 'sale-old',
    payment_method: 'MTN MoMo',
    created_at: makeLocalIso(2026, 11, 15, 10, 0),
    items: [
      makeItem({ id: 's-o-1', medicine_id: 'm2', medicine_name: 'Cetirizine Allergy Tabs', strength: '10mg', quantity: 1 }),
    ],
  });

  // Match 2nd item in multi-item sale case-insensitively
  assert.equal(matchesMedicineSearch(saleMulti, 'cetirizine'), true);
  assert.equal(matchesMedicineSearch(saleMulti, 'ALLERGY'), true);
  assert.equal(matchesMedicineSearch(saleCash, 'cetirizine'), false);

  const filtered = filterSalesHistory([saleCash, saleMulti, saleLastMonth], {
    dateFilter: 'today',
    medicineQuery: '  CETIRIZINE  ',
    paymentFilter: 'MTN MoMo',
    referenceNow: refNow,
  });
  assert.deepEqual(filtered.map((s) => s.id), ['sale-multi']);

  // Clearing search & payment filter restores normal sorted list for today (newest first)
  const restored = filterSalesHistory([saleCash, saleMulti, saleLastMonth], {
    dateFilter: 'today',
    medicineQuery: '',
    paymentFilter: 'all',
    referenceNow: refNow,
  });
  assert.deepEqual(restored.map((s) => s.id), ['sale-multi', 'sale-cash']);

  // Pagination preserves order and clamps out-of-range page numbers
  const many = Array.from({ length: 25 }, (_, i) => ({ id: i + 1 }));
  const p1 = paginateItems(many, 1, 20);
  const p2 = paginateItems(many, 2, 20);
  assert.equal(p1.totalPages, 2);
  assert.equal(p1.items.length, 20);
  assert.equal(p2.items.length, 5);
  assert.equal(p2.startIndex, 20);
  assert.equal(p2.endIndex, 25);
});

// 11. Date filtering with local business day boundaries
test('11. Date filtering enforces exact local business-day boundaries and date shifting', () => {
  const bounds = getLocalDateBounds('2026-12-29');
  assert.equal(bounds.start.getFullYear(), 2026);
  assert.equal(bounds.start.getMonth(), 11);
  assert.equal(bounds.start.getDate(), 29);
  assert.equal(bounds.start.getHours(), 0);
  assert.equal(bounds.end.getHours(), 23);
  assert.equal(bounds.end.getMinutes(), 59);
  assert.equal(bounds.end.getSeconds(), 59);

  const prevDayEnd = makeLocalIso(2026, 12, 28, 23, 59, 59);
  const sameDayStart = makeLocalIso(2026, 12, 29, 0, 0, 0);
  const sameDayEnd = makeLocalIso(2026, 12, 29, 23, 59, 59);
  const nextDayStart = makeLocalIso(2026, 12, 30, 0, 0, 0);

  assert.equal(isIsoWithinLocalDate(prevDayEnd, '2026-12-29'), false);
  assert.equal(isIsoWithinLocalDate(sameDayStart, '2026-12-29'), true);
  assert.equal(isIsoWithinLocalDate(sameDayEnd, '2026-12-29'), true);
  assert.equal(isIsoWithinLocalDate(nextDayStart, '2026-12-29'), false);

  assert.equal(shiftLocalDateString('2026-12-29', -1), '2026-12-28');
  assert.equal(shiftLocalDateString('2026-12-31', 1), '2027-01-01');
});

// 12. Dark and light mode styling hygiene
test('12. SalesHistoryPage and DailySalesSummaryView support dark and light mode with zero unmatched focus:bg-white', () => {
  for (const relPath of [
    'src/pages/SalesHistoryPage.tsx',
    'src/components/DailySalesSummaryView.tsx',
  ]) {
    const src = readSrc(relPath);
    assert.match(src, /dark:bg-slate-900/);
    assert.match(src, /dark:text-slate-100/);
    const lines = src.split(/\r?\n/);
    for (const line of lines) {
      if (/focus(-within)?:bg-white/.test(line)) {
        assert.match(
          line,
          /dark:focus(-within)?:bg-/,
          `Unmatched focus:bg-white without dark override in ${relPath}: ${line.trim()}`
        );
      }
    }
  }
});

// 13. Empty states
test('13. Empty states handle days with zero sales and days with only voided sales', () => {
  const empty = buildDailyMedicineSummary([], '2026-12-29');
  assert.equal(empty.rows.length, 0);
  assert.equal(empty.completedTransactions, 0);
  assert.equal(empty.totalUnitsSold, 0);
  assert.equal(empty.totalRevenue, 0);
  assert.equal(empty.distinctMedicinesSold, 0);

  const onlyVoided = buildDailyMedicineSummary(
    [
      makeSale({
        id: 'sale-only-void',
        status: 'voided',
        created_at: makeLocalIso(2026, 12, 29, 10, 0),
      }),
    ],
    '2026-12-29'
  );
  assert.equal(onlyVoided.rows.length, 0);
  assert.equal(onlyVoided.completedTransactions, 0);
  assert.equal(onlyVoided.voidedTransactions, 1);
  assert.equal(onlyVoided.totalUnitsSold, 0);
  assert.equal(onlyVoided.totalRevenue, 0);

  const pageSrc = readSrc('src/pages/SalesHistoryPage.tsx');
  assert.match(pageSrc, /No matching transactions found/);
  assert.match(pageSrc, /Clear filters/);
  const summarySrc = readSrc('src/components/DailySalesSummaryView.tsx');
  assert.match(summarySrc, /No completed medicine sales on/);
});

// 14. Existing receipt, WhatsApp, cancellation, and non-N+1 query regression checks
test('14. Receipt modal, cancellation refresh, single-query embedded loader, and accessibility remain intact', () => {
  const pageSrc = readSrc('src/pages/SalesHistoryPage.tsx');
  assert.match(pageSrc, /<ReceiptModal/);
  assert.match(pageSrc, /onSaleVoided=\{async \(updated\) =>/);
  assert.match(pageSrc, /setSummaryRefreshKey\(\(k\) => k \+ 1\)/);
  assert.match(pageSrc, /await onRefresh\(\)/);
  assert.match(pageSrc, /Canceled/);
  assert.match(pageSrc, /aria-expanded=\{isExpanded\}/);
  assert.match(pageSrc, /role="tablist"/);

  const summarySrc = readSrc('src/components/DailySalesSummaryView.tsx');
  assert.match(summarySrc, /useNotifications/);
  assert.match(summarySrc, /loadSalesForDateRange/);
  assert.match(summarySrc, /<th className="px-6 py-3\.5">Medicine<\/th>/);
  assert.match(summarySrc, /<th className="px-4 py-3\.5 text-right">Transactions<\/th>/);
  assert.match(summarySrc, /<th className="px-4 py-3\.5 text-right">Quantity Sold<\/th>/);
  assert.match(summarySrc, /<th className="px-6 py-3\.5 text-right">Sales Revenue<\/th>/);

  const storeSrc = readSrc('src/lib/store.ts');
  assert.match(storeSrc, /export async function loadSalesForDateRange\(/);
  assert.match(storeSrc, /\.select\('\*, sale_items\(\*\)'\)/);
});
