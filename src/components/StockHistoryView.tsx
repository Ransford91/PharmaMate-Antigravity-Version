import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Calendar,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  User,
  X,
} from 'lucide-react';
import { formatDateTime, parseLocalDate } from '../lib/format';
import { loadStockMovements } from '../lib/store';
import type {
  Medicine,
  PharmacyProfile,
  StockMovement,
  StockMovementType,
} from '../types';

interface StockHistoryViewProps {
  profile: PharmacyProfile;
  medicines: Medicine[];
  refreshKey: number;
  onOpenSaleReceipt: (saleId: string) => void;
}

const MOVEMENT_TYPE_META: Record<
  StockMovementType,
  { label: string; className: string }
> = {
  sale: {
    label: 'Sale',
    className:
      'bg-sky-50 text-sky-700 ring-1 ring-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:ring-sky-800/70',
  },
  sale_void: {
    label: 'Sale Void',
    className:
      'bg-amber-50 text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/70',
  },
  stock_received: {
    label: 'Stock Received',
    className:
      'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70',
  },
  manual_adjustment: {
    label: 'Manual Adjustment',
    className:
      'bg-slate-100 text-slate-700 ring-1 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700',
  },
  damaged: {
    label: 'Damaged',
    className:
      'bg-red-50 text-red-700 ring-1 ring-red-200 dark:bg-red-950/60 dark:text-red-300 dark:ring-red-800/70',
  },
  expired: {
    label: 'Expired',
    className:
      'bg-orange-50 text-orange-800 ring-1 ring-orange-200 dark:bg-orange-950/60 dark:text-orange-300 dark:ring-orange-800/70',
  },
  customer_return: {
    label: 'Customer Return',
    className:
      'bg-teal-50 text-teal-800 ring-1 ring-teal-200 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/70',
  },
  initial_stock: {
    label: 'Initial Stock',
    className:
      'bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800/70',
  },
};

const MOVEMENT_FILTER_OPTIONS: Array<{
  value: StockMovementType | 'all';
  label: string;
}> = [
  { value: 'all', label: 'All Types' },
  { value: 'sale', label: 'Sale' },
  { value: 'sale_void', label: 'Sale Void' },
  { value: 'stock_received', label: 'Stock Received' },
  { value: 'manual_adjustment', label: 'Manual Adjustment' },
  { value: 'damaged', label: 'Damaged' },
  { value: 'expired', label: 'Expired' },
  { value: 'customer_return', label: 'Customer Return' },
  { value: 'initial_stock', label: 'Initial Stock' },
];

type DatePreset = 'all' | 'today' | '7d' | '30d' | 'custom';

function toInputDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function StockHistoryView({
  profile,
  medicines,
  refreshKey,
  onOpenSaleReceipt,
}: StockHistoryViewProps) {
  const [search, setSearch] = useState('');
  const [batchFilter, setBatchFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<StockMovementType | 'all'>('all');
  const [datePreset, setDatePreset] = useState<DatePreset>('30d');
  const [startDate, setStartDate] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return toInputDate(d);
  });
  const [endDate, setEndDate] = useState<string>(() => toInputDate(new Date()));

  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [needsMigration, setNeedsMigration] = useState(false);

  const dateBounds = useMemo<{ startIso?: string; endIso?: string }>(() => {
    const now = new Date();
    if (datePreset === 'all') return {};
    if (datePreset === 'today') {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      const end = new Date(now);
      end.setHours(23, 59, 59, 999);
      return { startIso: start.toISOString(), endIso: end.toISOString() };
    }
    if (datePreset === '7d' || datePreset === '30d') {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      start.setDate(start.getDate() - (datePreset === '7d' ? 6 : 29));
      const end = new Date(now);
      end.setHours(23, 59, 59, 999);
      return { startIso: start.toISOString(), endIso: end.toISOString() };
    }
    const start = startDate ? parseLocalDate(startDate) : undefined;
    const end = endDate ? parseLocalDate(endDate) : undefined;
    if (start) start.setHours(0, 0, 0, 0);
    if (end) end.setHours(23, 59, 59, 999);
    return {
      startIso: start?.toISOString(),
      endIso: end?.toISOString(),
    };
  }, [datePreset, startDate, endDate]);

  const fetchMovements = useCallback(async () => {
    if (
      datePreset === 'custom' &&
      startDate &&
      endDate &&
      parseLocalDate(startDate) > parseLocalDate(endDate)
    ) {
      setError('Start date cannot be after end date.');
      setMovements([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError('');
    setNeedsMigration(false);
    try {
      const rows = await loadStockMovements({
        movementType: typeFilter,
        batchNumber: batchFilter,
        startIso: dateBounds.startIso,
        endIso: dateBounds.endIso,
      });
      setMovements(rows);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to load stock movements.';
      const lower = msg.toLowerCase();
      if (lower.includes('stock_movements') && (lower.includes('does not exist') || lower.includes('schema cache'))) {
        setNeedsMigration(true);
      } else {
        setError(msg);
      }
      setMovements([]);
    } finally {
      setLoading(false);
    }
  }, [datePreset, startDate, endDate, typeFilter, batchFilter, dateBounds]);

  useEffect(() => {
    void fetchMovements();
  }, [fetchMovements, refreshKey]);

  const batchOptions = useMemo(() => {
    const set = new Set<string>();
    for (const m of medicines) {
      if (m.batch_number.trim()) set.add(m.batch_number.trim());
    }
    for (const mv of movements) {
      if (mv.batch_number.trim()) set.add(mv.batch_number.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [medicines, movements]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return movements;
    return movements.filter(
      (mv) =>
        mv.medicine_name.toLowerCase().includes(q) ||
        mv.batch_number.toLowerCase().includes(q) ||
        mv.reason.toLowerCase().includes(q) ||
        mv.notes.toLowerCase().includes(q)
    );
  }, [movements, search]);

  const totals = useMemo(() => {
    let added = 0;
    let deducted = 0;
    for (const mv of filtered) {
      if (mv.quantity_changed > 0) added += mv.quantity_changed;
      else deducted += Math.abs(mv.quantity_changed);
    }
    return { added, deducted };
  }, [filtered]);

  const hasFilters =
    search.trim() !== '' ||
    batchFilter !== 'all' ||
    typeFilter !== 'all' ||
    datePreset !== '30d';

  const getResponsibleLabel = (userId: string) => {
    if (userId === profile.id) {
      return profile.pharmacist_name.trim() || profile.pharmacy_name || 'You';
    }
    return userId.startsWith('local-') ? profile.pharmacist_name.trim() || 'Pharmacist' : 'Staff Account';
  };

  return (
    <div className="space-y-5">
      {/* Summary Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-3xl border border-slate-200/90 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900 sm:p-5">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Movements Shown
          </p>
          <p className="mt-1.5 text-3xl font-extrabold text-slate-950 tabular-nums dark:text-slate-100">
            {filtered.length}
          </p>
        </div>
        <div className="rounded-3xl border border-emerald-200/90 bg-emerald-50/60 p-4 shadow-xs dark:border-emerald-800/60 dark:bg-emerald-950/35 sm:p-5">
          <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
            Total Added
          </p>
          <p className="mt-1.5 inline-flex items-center gap-1.5 text-3xl font-extrabold text-emerald-700 tabular-nums dark:text-emerald-300">
            <ArrowDownLeft className="h-6 w-6" />+{totals.added}
          </p>
        </div>
        <div className="rounded-3xl border border-red-200/90 bg-red-50/60 p-4 shadow-xs dark:border-red-800/60 dark:bg-red-950/35 sm:p-5">
          <p className="text-[11px] font-bold uppercase tracking-wider text-red-700 dark:text-red-300">
            Total Deducted
          </p>
          <p className="mt-1.5 inline-flex items-center gap-1.5 text-3xl font-extrabold text-red-600 tabular-nums dark:text-red-400">
            <ArrowUpRight className="h-6 w-6" />-{totals.deducted}
          </p>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="space-y-3 rounded-3xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-4.5 w-4.5 -translate-y-1/2 text-teal-700 dark:text-teal-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search medicine name, batch, or reason..."
              aria-label="Search stock movements"
              className="h-11 w-full rounded-2xl border border-slate-200 bg-slate-50 pl-11 pr-10 text-sm font-medium text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-700"
                aria-label="Clear search"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
            <select
              value={batchFilter}
              onChange={(e) => setBatchFilter(e.target.value)}
              aria-label="Filter by batch"
              className="h-11 rounded-2xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-800 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900 sm:w-40"
            >
              <option value="all">All Batches</option>
              {batchOptions.map((batch) => (
                <option key={batch} value={batch}>
                  {batch}
                </option>
              ))}
            </select>

            <select
              value={typeFilter}
              onChange={(e) =>
                setTypeFilter(e.target.value as StockMovementType | 'all')
              }
              aria-label="Filter by movement type"
              className="h-11 rounded-2xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-800 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900 sm:w-44"
            >
              {MOVEMENT_FILTER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Date Filter Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-1.5">
            <Calendar className="mr-1 h-4 w-4 text-slate-400" />
            {(
              [
                { id: 'today', label: 'Today' },
                { id: '7d', label: '7 Days' },
                { id: '30d', label: '30 Days' },
                { id: 'all', label: 'All Time' },
                { id: 'custom', label: 'Custom' },
              ] as Array<{ id: DatePreset; label: string }>
            ).map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => setDatePreset(preset.id)}
                className={`min-h-9 rounded-xl px-3 text-xs font-bold transition ${
                  datePreset === preset.id
                    ? 'bg-teal-700 text-white dark:bg-teal-600'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            {hasFilters && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setBatchFilter('all');
                  setTypeFilter('all');
                  setDatePreset('30d');
                }}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold text-teal-700 hover:bg-teal-50 dark:text-teal-300 dark:hover:bg-teal-950/60"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset
              </button>
            )}
            <button
              type="button"
              onClick={() => void fetchMovements()}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {datePreset === 'custom' && (
          <div className="grid grid-cols-1 gap-3 border-t border-slate-100 pt-3 dark:border-slate-800 sm:grid-cols-2 lg:max-w-lg">
            <div>
              <label
                htmlFor="sm-start-date"
                className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"
              >
                From
              </label>
              <input
                id="sm-start-date"
                type="date"
                value={startDate}
                max={endDate || toInputDate(new Date())}
                onChange={(e) => setStartDate(e.target.value)}
                className="h-10.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
              />
            </div>
            <div>
              <label
                htmlFor="sm-end-date"
                className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"
              >
                To
              </label>
              <input
                id="sm-end-date"
                type="date"
                value={endDate}
                min={startDate}
                max={toInputDate(new Date())}
                onChange={(e) => setEndDate(e.target.value)}
                className="h-10.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm font-semibold text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
              />
            </div>
          </div>
        )}
      </div>

      {/* Pending Migration Notice */}
      {needsMigration && (
        <div className="flex items-start gap-3 rounded-3xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-950 dark:border-amber-700/70 dark:bg-amber-950/45 dark:text-amber-200">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
          <div>
            <p className="font-extrabold">Stock History migration not applied yet</p>
            <p className="mt-1 text-xs font-medium">
              Apply <span className="font-mono font-bold">supabase/PharmaMate_V2_02_stock_movements.sql</span>{' '}
              in Supabase after backing up your database to activate the audit trail.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/55 dark:text-red-300">
          <AlertCircle className="h-5 w-5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Results Container */}
      {!needsMigration && (
        <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4 dark:border-slate-800">
            <div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-slate-100 sm:text-lg">
                Audit Trail
              </h2>
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Read-only record of every stock addition and deduction
              </p>
            </div>
            <span className="rounded-xl bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              Newest first
            </span>
          </div>

          {loading ? (
            <div className="flex flex-col items-center justify-center px-6 py-16 text-teal-700 dark:text-teal-300">
              <Loader2 className="h-8 w-8 animate-spin" />
              <p className="mt-3 text-sm font-bold">Loading stock movements...</p>
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
              <History className="mb-3 h-10 w-10 text-slate-300 dark:text-slate-600" />
              <p className="text-base font-bold text-slate-700 dark:text-slate-200">
                No stock movements found
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Future sales, voids, restocks, adjustments, and returns will appear here automatically.
              </p>
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden overflow-x-auto lg:block">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-100 bg-slate-50/80 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-400">
                    <tr>
                      <th className="px-5 py-3">Date &amp; Time</th>
                      <th className="px-4 py-3">Medicine / Batch</th>
                      <th className="px-4 py-3">Type</th>
                      <th className="px-4 py-3 text-center">Balance Change</th>
                      <th className="px-4 py-3">User</th>
                      <th className="px-4 py-3">Reason / Notes</th>
                      <th className="px-5 py-3 text-right">Ref</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filtered.map((mv) => {
                      const meta = MOVEMENT_TYPE_META[mv.movement_type];
                      const positive = mv.quantity_changed > 0;
                      const isSaleRef =
                        mv.reference_type === 'sale' && Boolean(mv.reference_id);
                      return (
                        <tr
                          key={mv.id}
                          className="transition hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                        >
                          <td className="whitespace-nowrap px-5 py-3.5 text-xs font-medium text-slate-600 tabular-nums dark:text-slate-300">
                            {formatDateTime(mv.created_at)}
                          </td>
                          <td className="px-4 py-3.5">
                            <p className="font-bold text-slate-900 dark:text-slate-100">
                              {mv.medicine_name}
                            </p>
                            <p className="mt-0.5 font-mono text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                              Batch: {mv.batch_number || '—'}
                            </p>
                          </td>
                          <td className="px-4 py-3.5">
                            <span
                              className={`inline-flex whitespace-nowrap rounded-lg px-2.5 py-1 text-[11px] font-bold ${meta.className}`}
                            >
                              {meta.label}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-center tabular-nums">
                            <div className="inline-flex items-center gap-1.5 text-xs font-bold">
                              <span className="text-slate-500 dark:text-slate-400">
                                {mv.quantity_before}
                              </span>
                              <ArrowRight className="h-3 w-3 text-slate-400" />
                              <span
                                className={`rounded-md px-1.5 py-0.5 font-extrabold ${
                                  positive
                                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                                    : 'bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300'
                                }`}
                              >
                                {positive ? `+${mv.quantity_changed}` : mv.quantity_changed}
                              </span>
                              <ArrowRight className="h-3 w-3 text-slate-400" />
                              <span className="text-slate-900 dark:text-slate-100">
                                {mv.quantity_after}
                              </span>
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-3.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
                            <span className="inline-flex items-center gap-1.5">
                              <User className="h-3.5 w-3.5 text-slate-400" />
                              {getResponsibleLabel(mv.user_id)}
                            </span>
                          </td>
                          <td className="max-w-xs px-4 py-3.5">
                            <p className="truncate text-xs font-semibold text-slate-700 dark:text-slate-200">
                              {mv.reason || '—'}
                            </p>
                            {mv.notes && (
                              <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                                {mv.notes}
                              </p>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-5 py-3.5 text-right">
                            {isSaleRef ? (
                              <button
                                type="button"
                                onClick={() => onOpenSaleReceipt(mv.reference_id!)}
                                className="inline-flex items-center gap-1 text-xs font-bold text-teal-700 hover:underline dark:text-teal-300"
                              >
                                View receipt
                                <ArrowUpRight className="h-3.5 w-3.5" />
                              </button>
                            ) : (
                              <span className="text-xs text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile / Tablet Card List */}
              <div className="divide-y divide-slate-100 dark:divide-slate-800 lg:hidden">
                {filtered.map((mv) => {
                  const meta = MOVEMENT_TYPE_META[mv.movement_type];
                  const positive = mv.quantity_changed > 0;
                  const isSaleRef =
                    mv.reference_type === 'sale' && Boolean(mv.reference_id);
                  return (
                    <div key={mv.id} className="space-y-2.5 p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-extrabold text-slate-900 dark:text-slate-100">
                            {mv.medicine_name}
                          </p>
                          <p className="font-mono text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                            Batch: {mv.batch_number || '—'} • {formatDateTime(mv.created_at)}
                          </p>
                        </div>
                        <span
                          className={`shrink-0 rounded-lg px-2 py-0.5 text-[11px] font-bold ${meta.className}`}
                        >
                          {meta.label}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-slate-50 px-3 py-2 text-xs font-bold tabular-nums dark:bg-slate-800/60">
                        <span className="text-slate-500 dark:text-slate-400">
                          Before: <strong className="text-slate-800 dark:text-slate-100">{mv.quantity_before}</strong>
                        </span>
                        <span
                          className={`rounded-md px-2 py-0.5 font-extrabold ${
                            positive
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                              : 'bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300'
                          }`}
                        >
                          {positive ? `+${mv.quantity_changed}` : mv.quantity_changed}
                        </span>
                        <span className="text-slate-500 dark:text-slate-400">
                          After: <strong className="text-slate-900 dark:text-slate-100">{mv.quantity_after}</strong>
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="text-slate-600 dark:text-slate-300">
                          {mv.reason || '—'}
                          {mv.notes ? ` • ${mv.notes}` : ''}
                        </span>
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                          <User className="h-3 w-3" />
                          {getResponsibleLabel(mv.user_id)}
                        </span>
                      </div>

                      {isSaleRef && (
                        <button
                          type="button"
                          onClick={() => onOpenSaleReceipt(mv.reference_id!)}
                          className="inline-flex items-center gap-1 text-xs font-bold text-teal-700 hover:underline dark:text-teal-300"
                        >
                          View receipt
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
