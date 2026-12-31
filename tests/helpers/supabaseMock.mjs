import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(__dirname, '..', '..');
export const storePath = path.join(repoRoot, 'src', 'lib', 'store.ts');
export const batchFoundationPath = path.join(
  repoRoot,
  'src',
  'lib',
  'batchFoundation.ts'
);

export const mockState = {
  isSupabaseConfigured: true,
  rpcCalls: [],
  fromCalls: [],
  rpcHandler: async () => ({ data: null, error: null }),
  tableHandler: async () => ({ data: [], error: null }),
};

const mockSupabaseModuleUrl = 'mock:supabase-shared';
const mockSupabaseSource = `
function record(entry) {
  globalThis.__PHARMAMATE_COMPAT_STATE__.fromCalls.push(entry);
}

function createQueryBuilder(table, op, payload) {
  const filters = [];
  const orders = [];
  const builder = {
    table,
    op,
    payload,
    selectCols: null,
    limitCount: null,
    rangeBounds: null,
    orExpr: null,
    select(cols) {
      this.selectCols = cols;
      record({ table, op: op === 'from' ? 'select' : op, cols, payload });
      return this;
    },
    eq(col, val) {
      filters.push({ type: 'eq', col, val });
      return this;
    },
    gte(col, val) {
      filters.push({ type: 'gte', col, val });
      return this;
    },
    lte(col, val) {
      filters.push({ type: 'lte', col, val });
      return this;
    },
    or(expr) {
      this.orExpr = expr;
      return this;
    },
    order(col, opts) {
      orders.push({ col, opts });
      return this;
    },
    limit(n) {
      this.limitCount = n;
      return this;
    },
    range(from, to) {
      this.rangeBounds = [from, to];
      return this;
    },
    async execute(mode = 'many') {
      const ctx = {
        table,
        op,
        payload,
        selectCols: this.selectCols,
        filters,
        orders,
        limitCount: this.limitCount,
        rangeBounds: this.rangeBounds,
        orExpr: this.orExpr,
        mode,
      };
      return await globalThis.__PHARMAMATE_COMPAT_STATE__.tableHandler(ctx);
    },
    single() {
      return this.execute('single');
    },
    maybeSingle() {
      return this.execute('maybeSingle');
    },
    then(onFulfilled, onRejected) {
      return this.execute('many').then(onFulfilled, onRejected);
    },
  };
  return builder;
}

export const isSupabaseConfigured = globalThis.__PHARMAMATE_COMPAT_STATE__.isSupabaseConfigured;
export const supabase = {
  rpc: async (name, params) => {
    globalThis.__PHARMAMATE_COMPAT_STATE__.rpcCalls.push({ name, params });
    return await globalThis.__PHARMAMATE_COMPAT_STATE__.rpcHandler(name, params);
  },
  from: (table) => {
    record({ table, op: 'from' });
    return {
      select: (cols) => createQueryBuilder(table, 'select', null).select(cols),
      update: (payload) => {
        record({ table, op: 'update', payload });
        return createQueryBuilder(table, 'update', payload);
      },
      insert: (payload) => {
        record({ table, op: 'insert', payload });
        return createQueryBuilder(table, 'insert', payload);
      },
      delete: () => {
        record({ table, op: 'delete' });
        return createQueryBuilder(table, 'delete', null);
      },
      upsert: (payload) => {
        record({ table, op: 'upsert', payload });
        return createQueryBuilder(table, 'upsert', payload);
      },
    };
  },
};
`;

globalThis.__PHARMAMATE_COMPAT_STATE__ = mockState;

let hooksRegistered = false;
export function registerSupabaseMockHooks() {
  if (hooksRegistered) return;
  hooksRegistered = true;

  registerHooks({
    resolve(specifier, context, nextResolve) {
      const parent = context.parentURL ?? '';
      if (specifier === './supabase' && parent.includes('/src/lib/')) {
        const mode = mockState.isSupabaseConfigured ? 'supa' : 'local';
        return {
          url: `${mockSupabaseModuleUrl}?mode=${mode}`,
          shortCircuit: true,
        };
      }
      if (
        (specifier === './format' ||
          specifier === './localSeed' ||
          specifier === './batchFoundation' ||
          specifier === './checkoutPayment' ||
          specifier === './breakBulk') &&
        parent.includes('/src/lib/')
      ) {
        const resolved = path.join(
          repoRoot,
          'src',
          'lib',
          `${specifier.slice(2)}.ts`
        );
        return { url: pathToFileURL(resolved).href, shortCircuit: true };
      }
      if (specifier === '../types' && parent.includes('/src/lib/')) {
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
}

export function createMemoryLocalStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

let importCounter = 0;
export async function loadStore(mode = 'supabase') {
  registerSupabaseMockHooks();
  mockState.isSupabaseConfigured = mode === 'supabase';
  mockState.rpcCalls = [];
  mockState.fromCalls = [];
  mockState.rpcHandler = async () => ({ data: null, error: null });
  mockState.tableHandler = async () => ({ data: [], error: null });
  return import(`${pathToFileURL(storePath).href}?compat=${++importCounter}`);
}

export async function loadBatchFoundation() {
  registerSupabaseMockHooks();
  return import(`${pathToFileURL(batchFoundationPath).href}?bf=${++importCounter}`);
}
