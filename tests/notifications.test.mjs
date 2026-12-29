import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  classifyOperationError,
  createNotificationItem,
  DEFAULT_NOTIFICATION_DURATIONS,
  isNetworkConnectionError,
  isUncertainTimeoutError,
  MAX_VISIBLE_NOTIFICATIONS,
  notificationsReducer,
} from '../src/lib/notifications.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function readSrc(relPath) {
  return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
}

test('createNotificationItem sets appropriate default durations for all 4 variants', () => {
  const s = createNotificationItem({ variant: 'success', title: 'Medicine added successfully!' }, 1000);
  const i = createNotificationItem({ variant: 'info', title: 'Signed out' }, 1001);
  const w = createNotificationItem({ variant: 'warning', title: 'Verify before retrying' }, 1002);
  const e = createNotificationItem({ variant: 'error', title: 'Save failed' }, 1003);

  assert.equal(s.durationMs, DEFAULT_NOTIFICATION_DURATIONS.success);
  assert.ok(s.durationMs >= 3000 && s.durationMs <= 5000);
  assert.equal(i.durationMs, DEFAULT_NOTIFICATION_DURATIONS.info);
  assert.ok(i.durationMs >= 3000 && i.durationMs <= 5000);
  assert.equal(w.durationMs, DEFAULT_NOTIFICATION_DURATIONS.warning);
  assert.equal(e.durationMs, DEFAULT_NOTIFICATION_DURATIONS.error);
  assert.notEqual(s.id, i.id);
});

test('notificationsReducer caps queue, avoids exact back-to-back duplicates, and supports manual dismiss', () => {
  let state = [];
  for (let idx = 1; idx <= MAX_VISIBLE_NOTIFICATIONS + 2; idx++) {
    state = notificationsReducer(state, {
      type: 'ADD',
      item: createNotificationItem({ variant: 'success', title: `Saved item ${idx}` }, 1000 + idx),
    });
  }
  assert.equal(state.length, MAX_VISIBLE_NOTIFICATIONS);
  assert.equal(state[0].title, 'Saved item 3');
  assert.equal(state[state.length - 1].title, `Saved item ${MAX_VISIBLE_NOTIFICATIONS + 2}`);

  // Exact duplicate replaces rather than stacking
  const dup = createNotificationItem({
    variant: 'success',
    title: `Saved item ${MAX_VISIBLE_NOTIFICATIONS + 2}`,
  });
  const afterDup = notificationsReducer(state, { type: 'ADD', item: dup });
  assert.equal(afterDup.length, MAX_VISIBLE_NOTIFICATIONS);
  assert.equal(afterDup[afterDup.length - 1].id, dup.id);

  // Manual dismiss removes only that notification
  const afterDismiss = notificationsReducer(afterDup, { type: 'DISMISS', id: dup.id });
  assert.equal(afterDismiss.length, MAX_VISIBLE_NOTIFICATIONS - 1);
  assert.ok(!afterDismiss.some((n) => n.id === dup.id));

  // Clear empties queue
  assert.deepEqual(notificationsReducer(afterDismiss, { type: 'CLEAR' }), []);
});

test('classifyOperationError preserves actual database/validation error cause', () => {
  const err = new Error('Not enough stock for Paracetamol 500mg (available: 2, requested: 5)');
  const result = classifyOperationError(err, 'Complete sale');

  assert.equal(result.variant, 'error');
  assert.equal(result.title, 'Complete sale failed');
  assert.equal(result.message, err.message);
  assert.equal(result.isUncertainTimeout, false);
  assert.equal(result.isNetworkError, false);
});

test('classifyOperationError detects uncertain timeouts and warns user to verify before retrying', () => {
  const cases = [
    new Error('504 Gateway Timeout'),
    new Error('canceling statement due to statement timeout'),
    new Error('context deadline exceeded'),
    Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }),
  ];

  for (const err of cases) {
    assert.equal(isUncertainTimeoutError(err), true);
    const result = classifyOperationError(err, 'Quick restock');
    assert.equal(result.variant, 'warning');
    assert.equal(result.isUncertainTimeout, true);
    assert.match(result.title, /timed out/i);
    assert.match(result.title, /verify/i);
    assert.match(result.message, /verify/i);
    assert.doesNotMatch(result.title, /success/i);
    assert.doesNotMatch(result.message, /success/i);
  }
});

test('classifyOperationError detects network connection errors cleanly', () => {
  const err = new Error('TypeError: Failed to fetch');
  assert.equal(isNetworkConnectionError(err), true);

  const result = classifyOperationError(err, 'Add medicine');
  assert.equal(result.variant, 'error');
  assert.equal(result.isNetworkError, true);
  assert.equal(result.isUncertainTimeout, false);
  assert.match(result.message, /network/i);
  assert.match(result.message, /verify/i);
});

test('NotificationViewport provides accessible roles, live regions, keyboard dismissal, and dark/light styling', () => {
  const src = readSrc('src/components/NotificationViewport.tsx');
  assert.match(src, /role=\{isUrgent \? 'alert' : 'status'\}/);
  assert.match(src, /aria-live=\{isUrgent \? 'assertive' : 'polite'\}/);
  assert.match(src, /aria-atomic="true"/);
  assert.match(src, /e\.key === 'Escape'/);
  assert.match(src, /aria-label=\{`Dismiss notification:/);
  assert.match(src, /print:hidden/);
  assert.match(src, /dark:bg-slate-900/);
  assert.match(src, /dark:text-slate-100/);
});

test('All major operations trigger centralized notifications only after database confirmation and guard against duplicate submits', () => {
  const inventorySrc = readSrc('src/pages/InventoryPage.tsx');
  assert.match(inventorySrc, /if \(saving\) return;/);
  assert.match(inventorySrc, /if \(!restockMed \|\| restockSaving\) return;/);
  assert.match(inventorySrc, /if \(!adjustMed \|\| adjustSaving\) return;/);
  assert.match(inventorySrc, /if \(!deletingMed \|\| archiving \|\| deleting\) return;/);
  assert.match(inventorySrc, /if \(restoringId\) return;/);
  assert.match(inventorySrc, /'Medicine added successfully!'/);
  assert.match(inventorySrc, /'Medicine updated successfully!'/);
  assert.match(inventorySrc, /'Stock restocked successfully!'/);
  assert.match(inventorySrc, /'Batch restocked successfully!'/);
  assert.match(inventorySrc, /'Stock adjusted successfully!'/);
  assert.match(inventorySrc, /'Medicine archived successfully!'/);
  assert.match(inventorySrc, /'Medicine restored successfully!'/);
  assert.match(inventorySrc, /notify\.notifyError\(/);

  // Confirm success notifications in InventoryPage appear strictly AFTER await calls
  assert.ok(
    inventorySrc.indexOf('await addMedicine(') <
      inventorySrc.indexOf("'Medicine added successfully!'")
  );
  assert.ok(
    inventorySrc.indexOf('await archiveMedicine(') <
      inventorySrc.indexOf("'Medicine archived successfully!'")
  );
  assert.ok(
    inventorySrc.indexOf('await restoreMedicine(') <
      inventorySrc.indexOf("'Medicine restored successfully!'")
  );

  const posSrc = readSrc('src/pages/PosPage.tsx');
  assert.match(posSrc, /if \(submitting\) return;/);
  assert.match(posSrc, /'Sale completed successfully!'/);
  assert.match(posSrc, /notify\.notifyError\('Complete sale', err\)/);
  assert.ok(
    posSrc.indexOf('await completeSale(') <
      posSrc.indexOf("'Sale completed successfully!'")
  );

  const receiptSrc = readSrc('src/components/ReceiptModal.tsx');
  assert.match(receiptSrc, /if \(voiding\) return;/);
  assert.match(receiptSrc, /'Sale voided successfully!'/);
  assert.match(receiptSrc, /notify\.notifyError\('Void sale', err\)/);
  assert.ok(
    receiptSrc.indexOf('await voidSale(') <
      receiptSrc.indexOf("'Sale voided successfully!'")
  );

  const suppliersSrc = readSrc('src/pages/SuppliersPage.tsx');
  assert.match(suppliersSrc, /if \(saving\) return;/);
  assert.match(suppliersSrc, /if \(!deleting \|\| saving\) return;/);
  assert.match(suppliersSrc, /'Supplier added successfully!'/);
  assert.match(suppliersSrc, /'Supplier updated successfully!'/);
  assert.match(suppliersSrc, /'Supplier deleted successfully!'/);

  const patientsSrc = readSrc('src/pages/PatientsPage.tsx');
  assert.match(patientsSrc, /if \(saving\) return;/);
  assert.match(patientsSrc, /if \(!payingPatient \|\| saving\) return;/);
  assert.match(patientsSrc, /'Patient added successfully!'/);
  assert.match(patientsSrc, /'Patient updated successfully!'/);
  assert.match(patientsSrc, /'Payment recorded successfully!'/);
  assert.match(patientsSrc, /await updatePatient\(/);

  const settingsSrc = readSrc('src/pages/SettingsPage.tsx');
  assert.match(settingsSrc, /if \(saving\) return;/);
  assert.match(settingsSrc, /'Settings updated successfully!'/);
  assert.match(settingsSrc, /notify\.notifyError\('Update settings', err\)/);

  const mainSrc = readSrc('src/main.tsx');
  assert.match(mainSrc, /<NotificationProvider>/);
});

test('Operation notification lifecycle never emits success on rejected or timed-out DB calls', async () => {
  const emitted = [];
  const runOperation = async (dbCall, actionLabel, successTitle) => {
    try {
      await dbCall();
      emitted.push(createNotificationItem({ variant: 'success', title: successTitle }));
    } catch (err) {
      const classified = classifyOperationError(err, actionLabel);
      emitted.push(
        createNotificationItem({
          variant: classified.variant,
          title: classified.title,
          message: classified.message,
        })
      );
    }
  };

  await runOperation(
    async () => {
      throw new Error('duplicate key value violates unique constraint');
    },
    'Add medicine',
    'Medicine added successfully!'
  );
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].variant, 'error');
  assert.doesNotMatch(emitted[0].title, /success/i);
  assert.match(emitted[0].message, /duplicate key/i);

  await runOperation(
    async () => {
      throw new Error('504 Gateway Timeout');
    },
    'Complete sale',
    'Sale completed successfully!'
  );
  assert.equal(emitted.length, 2);
  assert.equal(emitted[1].variant, 'warning');
  assert.doesNotMatch(emitted[1].title, /success/i);
  assert.match(emitted[1].message, /verify/i);

  await runOperation(async () => 'ok', 'Complete sale', 'Sale completed successfully!');
  assert.equal(emitted.length, 3);
  assert.equal(emitted[2].variant, 'success');
  assert.equal(emitted[2].title, 'Sale completed successfully!');
});
