import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const storePath = path.join(repoRoot, 'src', 'lib', 'store.ts');

// Shared mock state controlled per test
const state = {
  isSupabaseConfigured: true,
  rpcCalls: [],
  fromCalls: [],
  rpcHandler: async () => ({ data: null, error: null }),
};

const mockSupabaseModuleUrl = 'mock:supabase';
const mockSupabaseSource = `
export const isSupabaseConfigured = globalThis.__PHARMAMATE_TEST_STATE__.isSupabaseConfigured;
export const supabase = {
  rpc: async (name, params) => {
    globalThis.__PHARMAMATE_TEST_STATE__.rpcCalls.push({ name, params });
    return await globalThis.__PHARMAMATE_TEST_STATE__.rpcHandler(name, params);
  },
  from: (table) => {
    globalThis.__PHARMAMATE_TEST_STATE__.fromCalls.push({ table, op: 'from' });
    return {
      insert: (payload) => {
        globalThis.__PHARMAMATE_TEST_STATE__.fromCalls.push({ table, op: 'insert', payload });
        return {
          select: () => ({
            single: async () => {
              throw new Error('Unexpected direct insert fallback called');
            },
          }),
        };
      },
    };
  },
};
`;

globalThis.__PHARMAMATE_TEST_STATE__ = state;

// Intercept imports so Node loads the real TypeScript modules in src/lib/
// while substituting only ./supabase with the spy above.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === './supabase' &&
      context.parentURL &&
      context.parentURL.includes('/src/lib/')
    ) {
      const mode = state.isSupabaseConfigured ? 'supa' : 'local';
      return { url: `${mockSupabaseModuleUrl}?mode=${mode}`, shortCircuit: true };
    }
    if (
      (specifier === './format' ||
        specifier === './localSeed' ||
        specifier === './batchFoundation' ||
        specifier === './checkoutPayment' ||
        specifier === './breakBulk') &&
      context.parentURL &&
      context.parentURL.includes('/src/lib/')
    ) {
      const resolved = path.join(repoRoot, 'src', 'lib', `${specifier.slice(2)}.ts`);
      return { url: pathToFileURL(resolved).href, shortCircuit: true };
    }
    if (specifier === '../types' && context.parentURL?.includes('/src/lib/')) {
      const resolved = path.join(repoRoot, 'src', 'types', 'index.ts');
      return { url: pathToFileURL(resolved).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith(mockSupabaseModuleUrl)) {
      return { format: 'module', source: mockSupabaseSource, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

// Minimal in-memory localStorage mock for local development branch
function createMemoryLocalStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

let importCounter = 0;
async function loadStore(mode) {
  state.isSupabaseConfigured = mode === 'supabase';
  state.rpcCalls = [];
  state.fromCalls = [];
  // Unique query string forces fresh evaluation of store.ts with the current mode
  return import(`${pathToFileURL(storePath).href}?t=${++importCounter}`);
}

const sampleInput = {
  name: '  Amoxicillin Capsules  ',
  generic_name: '  Amoxicillin  ',
  brand: '  Kinapharma  ',
  category: 'Antibiotic',
  strength: '  500mg  ',
  selling_price: 28,
  cost_price: 17.5,
  stock_quantity: 40,
  batch_number: '  BN-AM100  ',
  expiry_date: '2027-08-15',
  supplier_id: 'sup-1',
  supplier_name: '  Kinapharma Ltd  ',
  requires_prescription: true,
};

const TEST_IDEM_KEY = 'create_med:test-key-123456';

test('store.ts addMedicine() contains no direct medicines insert fallback', () => {
  const src = fs.readFileSync(storePath, 'utf8');
  const start = src.indexOf('export async function addMedicine');
  const end = src.indexOf('export async function updateMedicine');
  assert.ok(start > -1 && end > start, 'Could not locate addMedicine() in store.ts');
  const body = src.slice(start, end);
  assert.equal(/\.from\(\s*['"]medicines['"]\s*\)/.test(body), false);
  assert.equal(/\.insert\(/.test(body), false);
});

test('PGRST202 does not cause a direct-insert fallback and throws actionable message', async () => {
  const { addMedicine } = await loadStore('supabase');
  state.rpcHandler = async () => ({
    data: null,
    error: {
      code: 'PGRST202',
      message:
        'Could not find the function public.create_medicine_with_opening_stock(p_name) in the schema cache',
    },
  });

  await assert.rejects(
    () => addMedicine(sampleInput, TEST_IDEM_KEY),
    (err) => {
      assert.match(err.message, /not completed through the protected RPC/i);
      assert.match(err.message, /create_medicine_with_opening_stock/);
      assert.match(err.message, /refresh/i);
      assert.match(err.message, /schema cache/i);
      return true;
    }
  );
  assert.equal(state.rpcCalls.length, 1);
  assert.equal(state.rpcCalls[0].params.p_idempotency_key, TEST_IDEM_KEY);
  assert.equal(state.fromCalls.length, 0);
});

test('42883 does not cause a direct-insert fallback and throws actionable message', async () => {
  const { addMedicine } = await loadStore('supabase');
  state.rpcHandler = async () => ({
    data: null,
    error: {
      code: '42883',
      message:
        'function public.create_medicine_with_opening_stock(text, text) does not exist',
    },
  });

  await assert.rejects(
    () => addMedicine(sampleInput, TEST_IDEM_KEY),
    (err) => {
      assert.match(err.message, /not completed through the protected RPC/i);
      assert.match(err.message, /schema cache/i);
      return true;
    }
  );
  assert.equal(state.rpcCalls.length, 1);
  assert.equal(state.fromCalls.length, 0);
});

test('PGRST002 schema-cache failure does not cause a direct-insert fallback', async () => {
  const { addMedicine } = await loadStore('supabase');
  state.rpcHandler = async () => ({
    data: null,
    error: {
      code: 'PGRST002',
      message: 'Could not query the database for the schema cache. Retrying.',
    },
  });

  await assert.rejects(
    () => addMedicine(sampleInput, TEST_IDEM_KEY),
    /not completed through the protected RPC/i
  );
  assert.equal(state.rpcCalls.length, 1);
  assert.equal(state.fromCalls.length, 0);
});

test('Permission error (42501) does not cause a direct-insert fallback', async () => {
  const { addMedicine } = await loadStore('supabase');
  state.rpcHandler = async () => ({
    data: null,
    error: {
      code: '42501',
      message: 'permission denied for function create_medicine_with_opening_stock',
    },
  });

  await assert.rejects(
    () => addMedicine(sampleInput, TEST_IDEM_KEY),
    /permission denied for function create_medicine_with_opening_stock/
  );
  assert.equal(state.rpcCalls.length, 1);
  assert.equal(state.fromCalls.length, 0);
});

test('Idempotency conflict error does not cause a direct-insert fallback', async () => {
  const { addMedicine } = await loadStore('supabase');
  state.rpcHandler = async () => ({
    data: null,
    error: {
      code: 'P0001',
      message: 'Idempotency key was already used with different medicine details.',
    },
  });

  await assert.rejects(
    () => addMedicine(sampleInput, TEST_IDEM_KEY),
    /Idempotency key was already used with different medicine details\./
  );
  assert.equal(state.rpcCalls.length, 1);
  assert.equal(state.fromCalls.length, 0);
});

test('Network error (returned error and thrown rejection) does not cause a fallback', async () => {
  const { addMedicine } = await loadStore('supabase');

  state.rpcHandler = async () => ({
    data: null,
    error: { message: 'TypeError: Failed to fetch' },
  });
  await assert.rejects(
    () => addMedicine(sampleInput, TEST_IDEM_KEY),
    /Failed to fetch/
  );
  assert.equal(state.fromCalls.length, 0);

  state.rpcHandler = async () => {
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(
    () => addMedicine(sampleInput, TEST_IDEM_KEY),
    /Failed to fetch/
  );
  assert.equal(state.rpcCalls.length, 2);
  assert.equal(state.fromCalls.length, 0);
});

test('Successful RPC creation sends all 14 parameters and maps returned record', async () => {
  const { addMedicine } = await loadStore('supabase');
  state.rpcHandler = async (name, params) => {
    assert.equal(name, 'create_medicine_with_opening_stock');
    assert.equal(Object.keys(params).length, 14);
    assert.deepEqual(params, {
      p_name: 'Amoxicillin Capsules',
      p_generic_name: 'Amoxicillin',
      p_brand: 'Kinapharma',
      p_category: 'Antibiotic',
      p_strength: '500mg',
      p_selling_price: 28,
      p_cost_price: 17.5,
      p_initial_stock: 40,
      p_batch_number: 'BN-AM100',
      p_expiry_date: '2027-08-15',
      p_supplier_id: 'sup-1',
      p_supplier_name: 'Kinapharma Ltd',
      p_requires_prescription: true,
      p_idempotency_key: TEST_IDEM_KEY,
    });
    return {
      data: {
        id: 'med-uuid-1',
        name: 'Amoxicillin Capsules',
        generic_name: 'Amoxicillin',
        brand: 'Kinapharma',
        category: 'Antibiotic',
        strength: '500mg',
        selling_price: '28.00',
        cost_price: '17.50',
        stock_quantity: 40,
        batch_number: 'BN-AM100',
        expiry_date: '2027-08-15',
        supplier_id: 'sup-1',
        supplier_name: 'Kinapharma Ltd',
        requires_prescription: true,
        is_archived: false,
        archived_at: null,
        archived_reason: '',
        created_at: '2026-12-28T00:00:00.000Z',
        updated_at: '2026-12-28T00:00:00.000Z',
      },
      error: null,
    };
  };

  const created = await addMedicine(sampleInput, TEST_IDEM_KEY);
  assert.equal(created.id, 'med-uuid-1');
  assert.equal(created.selling_price, 28);
  assert.equal(created.cost_price, 17.5);
  assert.equal(created.stock_quantity, 40);
  assert.equal(created.is_archived, false);
  assert.equal(state.fromCalls.length, 0);
});

test('Local development creation still works with opening batch, audit movement, and idempotency', async () => {
  globalThis.localStorage = createMemoryLocalStorage();
  const { addMedicine, loadMedicineBatches, loadStockMovements } = await loadStore('local');

  // Positive opening stock
  const created = await addMedicine(sampleInput, TEST_IDEM_KEY);
  assert.equal(created.name, 'Amoxicillin Capsules');
  assert.equal(created.stock_quantity, 40);
  assert.equal(state.rpcCalls.length, 0);
  assert.equal(state.fromCalls.length, 0);

  const batches = await loadMedicineBatches(created.id);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].quantity_received, 40);
  assert.equal(batches[0].quantity_remaining, 40);
  assert.equal(batches[0].is_opening_balance, true);

  const movements = await loadStockMovements();
  const initMovement = movements.find((m) => m.medicine_id === created.id);
  assert.ok(initMovement, 'Expected initial_stock movement for positive opening stock');
  assert.equal(initMovement.movement_type, 'initial_stock');
  assert.equal(initMovement.batch_id, batches[0].id);
  assert.equal(initMovement.quantity_changed, 40);

  // Identical retry returns original record with no duplicate
  const retry = await addMedicine(sampleInput, TEST_IDEM_KEY);
  assert.equal(retry.id, created.id);

  // Conflicting payload with same key fails
  await assert.rejects(
    () => addMedicine({ ...sampleInput, selling_price: 99 }, TEST_IDEM_KEY),
    /Idempotency key was already used with different medicine details\./
  );

  // Zero opening stock creates 0-stock opening batch and no initial_stock movement
  const zeroMed = await addMedicine(
    { ...sampleInput, name: 'Zinc Tablets', stock_quantity: 0, batch_number: 'BN-ZN01' },
    'create_med:zero-key-123456'
  );
  assert.equal(zeroMed.stock_quantity, 0);
  const zeroBatches = await loadMedicineBatches(zeroMed.id);
  assert.equal(zeroBatches.length, 1);
  assert.equal(zeroBatches[0].quantity_remaining, 0);
  const afterMovements = await loadStockMovements();
  assert.equal(
    afterMovements.some((m) => m.medicine_id === zeroMed.id),
    false,
    'Zero opening stock must not create an initial_stock movement'
  );
});

test('entire src/ frontend contains no direct .from("medicines").insert() calls', () => {
  const srcRoot = path.join(repoRoot, 'src');
  const matches = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
        const content = fs.readFileSync(full, 'utf8');
        if (/\.from\(\s*['"`]medicines['"`]\s*\)[\s\S]{0,120}?\.insert\s*\(/.test(content)) {
          matches.push(path.relative(repoRoot, full));
        }
      }
    }
  }
  walk(srcRoot);
  assert.deepEqual(matches, []);
});

test('V2.03.01 SQL revokes direct medicines INSERT, preserves SELECT/DELETE/column UPDATE & RPC, and guards in DO block', () => {
  const sqlPath = path.join(repoRoot, 'supabase', 'PharmaMate_V2_03_01_batches.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');
  const sqlNoComments = sql.replace(/--.*$/gm, '');
  const sqlTopLevel = sqlNoComments.replace(/\$\$[\s\S]*?\$\$/g, '$$$$');

  // Revokes ALL (including INSERT) from public, anon, authenticated
  assert.match(
    sqlTopLevel,
    /revoke all on table public\.medicines from public, anon, authenticated;/i
  );
  // No table-level or column-level INSERT grant to any client role
  assert.equal(
    /grant\s+[^;]*\binsert\b[^;]*on\s+table\s+public\.medicines\s+to\s+(?:public|anon|authenticated)/i.test(
      sqlTopLevel
    ),
    false
  );
  // Preserves SELECT, DELETE
  assert.match(
    sqlTopLevel,
    /grant select, delete on table public\.medicines to authenticated;/i
  );
  // Preserves approved 10-column UPDATE grant (excluding stock_quantity, batch_number,
  // expiry_date, and archival/identity columns — H1 database-level batch protection)
  const colGrant = sqlTopLevel.match(
    /grant update \(([\s\S]*?)\) on table public\.medicines to authenticated;/i
  );
  assert.ok(colGrant, 'Missing approved column-level UPDATE grant');
  const cols = colGrant[1].split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  assert.deepEqual(cols, [
    'name',
    'generic_name',
    'brand',
    'category',
    'strength',
    'selling_price',
    'cost_price',
    'supplier_id',
    'supplier_name',
    'requires_prescription',
  ]);
  assert.equal(cols.includes('batch_number'), false);
  assert.equal(cols.includes('expiry_date'), false);
  assert.equal(cols.includes('stock_quantity'), false);

  // H1: BEFORE UPDATE trigger protects stock_quantity, batch_number, and expiry_date
  // for authenticated/anon while remaining non-SECURITY DEFINER so trusted
  // SECURITY DEFINER sync_medicine_from_batches can still synchronize aggregates.
  const triggerFnMatch = sql.match(
    /create or replace function private\.protect_medicine_stock_quantity\(\)[\s\S]*?as \$\$([\s\S]*?)\$\$;/i
  );
  assert.ok(triggerFnMatch, 'Missing private.protect_medicine_stock_quantity()');
  assert.equal(/security definer/i.test(triggerFnMatch[0]), false);
  assert.match(triggerFnMatch[1], /current_user in \('authenticated', 'anon'\)/i);
  assert.match(triggerFnMatch[1], /new\.stock_quantity is distinct from old\.stock_quantity/i);
  assert.match(triggerFnMatch[1], /new\.batch_number is distinct from old\.batch_number/i);
  assert.match(triggerFnMatch[1], /new\.expiry_date is distinct from old\.expiry_date/i);

  // H1: Post-migration §12 H guard checks table-level, column_privileges, and
  // effective has_column_privilege UPDATE on protected columns, trigger status,
  // and SECURITY DEFINER non-client ownership of sync_medicine_from_batches.
  assert.match(sql, /has_table_privilege\('authenticated', 'public\.medicines', 'UPDATE'\)/);
  assert.match(sql, /has_column_privilege\('authenticated', c\.oid, a\.attnum, 'UPDATE'\)/);
  assert.match(sql, /'batch_number'/);
  assert.match(sql, /'expiry_date'/);
  assert.match(sql, /t\.tgname = 'trg_medicines_protect_stock_quantity'/);
  assert.match(sql, /p\.proname = 'sync_medicine_from_batches'[\s\S]*?p\.prosecdef = true/);

  // Protected RPC stays SECURITY DEFINER, pinned search_path, executable by authenticated only
  const rpcMatch = sql.match(
    /create or replace function public\.create_medicine_with_opening_stock\([\s\S]*?as \$\$([\s\S]*?)\$\$;/i
  );
  assert.ok(rpcMatch, 'Missing create_medicine_with_opening_stock RPC');
  assert.match(rpcMatch[0], /security definer/i);
  assert.match(rpcMatch[0], /set search_path = public, pg_temp/i);
  assert.match(rpcMatch[1], /insert into public\.medicines/i);
  assert.match(
    sqlTopLevel,
    /revoke execute on function public\.create_medicine_with_opening_stock\([\s\S]*?\) from public, anon;/i
  );
  assert.match(
    sqlTopLevel,
    /grant execute on function public\.create_medicine_with_opening_stock\([\s\S]*?\) to authenticated;/i
  );

  // Preserves opening-batch trigger, initial-stock trigger, and immutable snapshot table
  assert.match(sqlTopLevel, /create trigger trg_medicines_create_opening_batch/i);
  assert.match(sqlTopLevel, /create trigger trg_medicines_initial_stock_movement/i);
  assert.match(sqlTopLevel, /create table if not exists private\.medicine_creation_requests/i);
  assert.match(sqlTopLevel, /create trigger trg_med_creation_requests_immutable/i);

  // Post-migration DO block explicitly checks anon & authenticated lack INSERT
  // (never calls invalid has_table_privilege('public', ...))
  assert.match(sql, /has_table_privilege\('anon', 'public\.medicines', 'INSERT'\)/);
  assert.match(sql, /has_table_privilege\('authenticated', 'public\.medicines', 'INSERT'\)/);
  assert.equal(/has_table_privilege\('public',/i.test(sqlNoComments), false);
  assert.match(sql, /information_schema\.column_privileges/);
  assert.match(
    sql,
    /must not have direct table- or column-level INSERT privilege on public\.medicines/
  );
});

test('V2.03.01 SQL §12 G checks effective column-level INSERT via has_column_privilege & documents frontend-first cutover', () => {
  const sqlPath = path.join(repoRoot, 'supabase', 'PharmaMate_V2_03_01_batches.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8').replace(/\r\n/g, '\n');
  const sqlNoComments = sql.replace(/--.*$/gm, '');

  // Controlled frontend-first / maintenance-window deployment order comment
  assert.match(sql, /FRONTEND-FIRST\s*\/\s*MAINTENANCE WINDOW/i);
  assert.match(sql, /Deploy the updated frontend first/i);
  assert.match(sql, /refresh open browser tabs/i);
  assert.match(sql, /Apply this SQL migration once/i);

  // Extract §12 G guard block from the final DO $$ block
  const gStart = sqlNoComments.indexOf("has_table_privilege('anon', 'public.medicines', 'INSERT')");
  const gEnd = sqlNoComments.indexOf('end;\n$$;', gStart);
  assert.ok(gStart > -1 && gEnd > gStart, 'Could not locate §12 G guard block');
  const guardBlock = sqlNoComments.slice(gStart, gEnd);

  // Must retain table-level and information_schema checks
  assert.match(guardBlock, /has_table_privilege\('anon', 'public\.medicines', 'INSERT'\)/);
  assert.match(guardBlock, /has_table_privilege\('authenticated', 'public\.medicines', 'INSERT'\)/);
  assert.match(guardBlock, /information_schema\.column_privileges/);

  // Must check effective column-level INSERT across all non-dropped user columns
  assert.match(guardBlock, /from\s+pg_attribute\s+a/i);
  assert.match(guardBlock, /join\s+pg_class\s+c\s+on\s+c\.oid\s*=\s*a\.attrelid/i);
  assert.match(guardBlock, /join\s+pg_namespace\s+n\s+on\s+n\.oid\s*=\s*c\.relnamespace/i);
  assert.match(guardBlock, /n\.nspname\s*=\s*'public'/i);
  assert.match(guardBlock, /c\.relname\s*=\s*'medicines'/i);
  assert.match(guardBlock, /a\.attnum\s*>\s*0/i);
  assert.match(guardBlock, /not\s+a\.attisdropped/i);
  assert.match(
    guardBlock,
    /has_column_privilege\('anon',\s*c\.oid,\s*a\.attnum,\s*'INSERT'\)/i
  );
  assert.match(
    guardBlock,
    /has_column_privilege\('authenticated',\s*c\.oid,\s*a\.attnum,\s*'INSERT'\)/i
  );
  assert.equal(/has_column_privilege\('public',/i.test(guardBlock), false);

  // Offline behavioral simulation: role-inherited column INSERT privilege triggers abort
  const roleMemberships = {
    anon: ['public'],
    authenticated: ['public', 'legacy_med_writer'],
  };
  const columnInsertGrants = new Map([
    // Grant exists ONLY on a parent group role (not directly on authenticated/PUBLIC)
    ['legacy_med_writer:name', true],
  ]);
  const effectiveColInsert = (role, col) =>
    [role, ...(roleMemberships[role] ?? [])].some((r) =>
      Boolean(columnInsertGrants.get(`${r}:${col}`))
    );
  const medicinesCols = [
    { attnum: 1, name: 'id', dropped: false },
    { attnum: 2, name: 'name', dropped: false },
    { attnum: 3, name: 'old_col', dropped: true },
  ];
  const wouldAbort = (hasRoleTableInsert, hasDirectColGrant) => {
    if (hasRoleTableInsert || hasDirectColGrant) return true;
    return medicinesCols.some(
      (c) =>
        c.attnum > 0 &&
        !c.dropped &&
        (effectiveColInsert('anon', c.name) || effectiveColInsert('authenticated', c.name))
    );
  };
  assert.equal(wouldAbort(false, false), true, 'Inherited column INSERT must abort migration');

  columnInsertGrants.clear();
  assert.equal(wouldAbort(false, false), false, 'Clean state must allow migration commit');
});

test('V2.03.01 SQL uses global default-privilege revoke (not ineffective schema-scoped PUBLIC revoke), preserves explicit grants & §12 D', () => {
  const sqlPath = path.join(repoRoot, 'supabase', 'PharmaMate_V2_03_01_batches.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');
  const sqlNoComments = sql.replace(/--.*$/gm, '');
  const sqlTopLevel = sqlNoComments.replace(/\$\$[\s\S]*?\$\$/g, '$$$$');

  // Must NOT rely on ineffective schema-specific REVOKE ... FROM PUBLIC
  assert.equal(
    /alter\s+default\s+privileges\s+in\s+schema\s+private\s+revoke\s+execute\s+on\s+functions\s+from\s+[^;]*\bpublic\b/i.test(
      sqlTopLevel
    ),
    false,
    'Schema-specific ALTER DEFAULT PRIVILEGES IN SCHEMA private cannot revoke global PUBLIC EXECUTE'
  );

  // Must use global (no IN SCHEMA) ALTER DEFAULT PRIVILEGES revoking PUBLIC, anon, authenticated
  assert.match(
    sqlTopLevel,
    /alter default privileges\s+revoke execute on functions from public, anon, authenticated;/i
  );

  // May additionally strip additive schema-scoped grants for anon/authenticated (without PUBLIC)
  assert.match(
    sqlTopLevel,
    /alter default privileges in schema private\s+revoke execute on functions from anon, authenticated;/i
  );

  // Every public RPC defined in this migration MUST have an explicit GRANT EXECUTE ... TO authenticated
  // so the global default-privilege revoke cannot break any RPC in V2.03.01.
  const definedPublicRpcs = [
    ...sqlNoComments.matchAll(/create or replace function public\.([a-z0-9_]+)\s*\(/gi),
  ].map((m) => m[1]);
  assert.deepEqual(definedPublicRpcs.sort(), [
    'adjust_medicine_stock',
    'archive_medicine',
    'complete_sale',
    'create_medicine_with_opening_stock',
    'restore_medicine',
    'void_sale',
  ]);
  for (const rpcName of definedPublicRpcs) {
    assert.match(
      sqlTopLevel,
      new RegExp(`grant execute on function public\\.${rpcName}\\([^;]*?\\)\\s+to authenticated;`, 'i'),
      `Missing explicit GRANT EXECUTE ... TO authenticated for public.${rpcName}`
    );
  }

  // Every private function defined in this migration MUST have an explicit REVOKE EXECUTE
  const definedPrivateFns = [
    ...sqlNoComments.matchAll(/create or replace function private\.([a-z0-9_]+)\s*\(/gi),
  ].map((m) => m[1]);
  assert.equal(definedPrivateFns.length, 11);
  for (const fnName of definedPrivateFns) {
    assert.match(
      sqlTopLevel,
      new RegExp(
        `revoke execute on function private\\.${fnName}\\([^;]*?\\)\\s+from public, anon, authenticated;`,
        'i'
      ),
      `Missing explicit REVOKE EXECUTE for private.${fnName}`
    );
  }

  // Comments must document cross-schema scope, public RPC impact, and per-creator-role limit
  assert.match(sql, /CROSS-SCHEMA SCOPE/i);
  assert.match(sql, /IMPACT ON PUBLIC RPCS/i);
  assert.match(sql, /CREATOR-ROLE LIMITATION/i);
  assert.match(sql, /current_user/i);
  assert.match(sql, /for role <role_name>\s+--\s+revoke execute on functions from public, anon, authenticated;/i);

  // Offline model of PostgreSQL pg_default_acl additive semantics:
  // a schema-scoped REVOKE cannot remove PostgreSQL's built-in global PUBLIC EXECUTE grant.
  function computeEffectiveDefaultExecute(globalPublicRevoked, globalDirectGrants, schemaScopedRevokes, role, schema) {
    const builtInPublic = !globalPublicRevoked;
    if (role === 'PUBLIC') return builtInPublic;
    const directGrant = globalDirectGrants.has(role) && !schemaScopedRevokes.has(`${schema}:${role}`);
    return builtInPublic || directGrant;
  }
  assert.equal(
    computeEffectiveDefaultExecute(
      false,
      new Set(['anon', 'authenticated']),
      new Set(['private:anon', 'private:authenticated', 'private:PUBLIC']),
      'authenticated',
      'private'
    ),
    true,
    'Model confirms schema-scoped revoke alone fails to cancel global PUBLIC default'
  );
  assert.equal(
    computeEffectiveDefaultExecute(
      true,
      new Set(),
      new Set(['private:anon', 'private:authenticated']),
      'authenticated',
      'private'
    ),
    false,
    'Model confirms global revoke cancels inherited PUBLIC default for future private functions'
  );

  // Existing §12 D check for current private functions remains intact
  assert.match(
    sql,
    /has_function_privilege\('anon', p\.oid, 'EXECUTE'\)\s+or has_function_privilege\('authenticated', p\.oid, 'EXECUTE'\)/i
  );
  assert.match(
    sql,
    /function\(s\) in schema private are still executable by anon or authenticated/i
  );
});
