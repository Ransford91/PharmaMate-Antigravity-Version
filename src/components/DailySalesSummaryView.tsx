import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Banknote,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Layers,
  Loader2,
  Package,
  Pill,
  Receipt,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { useNotifications } from '../context/NotificationContext';
import { formatDate, formatGHS, getTodayDateString } from '../lib/format';
import {
  buildDailyMedicineSummary,
  getLocalDateBounds,
  shiftLocalDateString,
} from '../lib/salesAnalytics';
import { loadSalesForDateRange } from '../lib/store';
import { isSupabaseConfigured } from '../lib/supabase';
import type { Sale } from '../types';

interface DailySalesSummaryViewProps {
  /** Workspace sales already in memory (used in local mode & as instant initial state) */
  workspaceSales: Sale[];
  /** Incremented whenever a sale is voided or workspace refreshes */
  refreshKey: number;
}

export function DailySalesSummaryView({
  workspaceSales,
  refreshKey,
}: DailySalesSummaryViewProps) {
  const notify = useNotifications();
  const todayStr = getTodayDateString();
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [medicineSearch, setMedicineSearch] = useState('');
  const [daySales, setDaySales] = useState<{ dateStr: string; rows: Sale[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [retryTick, setRetryTick] = useState(0);

  // Cache single-day queries by `${refreshKey}:${dateStr}` to avoid redundant Supabase calls
  const cacheRef = useRef<Map<string, Sale[]>>(new Map());
  const lastRefreshKeyRef = useRef<number>(refreshKey);

  useEffect(() => {
    if (lastRefreshKeyRef.current !== refreshKey) {
      cacheRef.current.clear();
      lastRefreshKeyRef.current = refreshKey;
    }
  }, [refreshKey]);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setDaySales(null);
      setLoading(false);
      setLoadError('');
      return;
    }

    const cacheKey = `${refreshKey}:${selectedDate}`;
    if (retryTick === 0 && cacheRef.current.has(cacheKey)) {
      setDaySales({
        dateStr: selectedDate,
        rows: cacheRef.current.get(cacheKey) ?? [],
      });
      setLoading(false);
      setLoadError('');
      return;
    }

    let active = true;
    const { startIso, endIso } = getLocalDateBounds(selectedDate);
    setLoading(true);
    setLoadError('');

    loadSalesForDateRange(startIso, endIso)
      .then((rows) => {
        if (!active) return;
        cacheRef.current.set(cacheKey, rows);
        setDaySales({ dateStr: selectedDate, rows });
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        const classified = notify.notifyError('Load daily sales summary', err);
        setLoadError(classified.message);
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [selectedDate, refreshKey, retryTick, notify]);

  const effectiveSales = useMemo(() => {
    if (!isSupabaseConfigured) return workspaceSales;
    if (daySales && daySales.dateStr === selectedDate) return daySales.rows;
    return workspaceSales;
  }, [workspaceSales, daySales, selectedDate]);

  const summary = useMemo(
    () => buildDailyMedicineSummary(effectiveSales, selectedDate),
    [effectiveSales, selectedDate]
  );

  const visibleRows = useMemo(() => {
    const q = medicineSearch.trim().toLowerCase();
    if (!q) return summary.rows;
    return summary.rows.filter(
      (row) =>
        row.medicineName.toLowerCase().includes(q) ||
        row.genericName.toLowerCase().includes(q)
    );
  }, [summary.rows, medicineSearch]);

  const yesterdayStr = shiftLocalDateString(todayStr, -1);
  const isToday = selectedDate === todayStr;
  const isYesterday = selectedDate === yesterdayStr;
  const canStepForward = selectedDate < todayStr;

  const handleDateChange = (nextDate: string) => {
    if (!nextDate) return;
    setRetryTick(0);
    setSelectedDate(nextDate);
  };

  return (
    <div className="space-y-5">
      {/* Date Selection Toolbar */}
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:items-center sm:justify-between sm:px-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-50/90 text-teal-800 dark:bg-teal-950/70 dark:text-teal-300">
            <Calendar className="h-4.5 w-4.5" />
          </div>
          <div>
            <p className="text-sm font-extrabold tracking-tight text-slate-900 tabular-nums dark:text-slate-100 sm:text-[15px]">
              {formatDate(selectedDate)}
              {isToday && (
                <span className="ml-2 rounded-full bg-teal-100 px-2 py-0.5 text-[11px] font-bold text-teal-800 dark:bg-teal-950 dark:text-teal-300">
                  Today
                </span>
              )}
            </p>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Completed medicine sales grouped for the selected local business day
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => handleDateChange(todayStr)}
              className={`min-h-9 rounded-lg px-3 text-xs font-bold transition ${
                isToday
                  ? 'bg-white text-teal-800 shadow-xs ring-1 ring-slate-200/70 dark:bg-slate-900 dark:text-teal-300 dark:ring-slate-700'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              }`}
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => handleDateChange(yesterdayStr)}
              className={`min-h-9 rounded-lg px-3 text-xs font-bold transition ${
                isYesterday
                  ? 'bg-white text-teal-800 shadow-xs ring-1 ring-slate-200/70 dark:bg-slate-900 dark:text-teal-300 dark:ring-slate-700'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              }`}
            >
              Yesterday
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleDateChange(shiftLocalDateString(selectedDate, -1))}
              aria-label="Previous day"
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>

            <input
              id="daily-summary-date"
              type="date"
              value={selectedDate}
              max={todayStr}
              onChange={(e) => handleDateChange(e.target.value)}
              aria-label="Select business date for daily medicine summary"
              className="h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
            />

            <button
              type="button"
              disabled={!canStepForward}
              onClick={() => handleDateChange(shiftLocalDateString(selectedDate, 1))}
              aria-label="Next day"
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 transition hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Error State Banner */}
      {loadError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-200"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4.5 w-4.5 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => setRetryTick((t) => t + 1)}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-white px-3 text-xs font-extrabold text-red-700 ring-1 ring-red-200 transition hover:bg-red-100 dark:bg-slate-900 dark:text-red-300 dark:ring-red-800/80 dark:hover:bg-red-950"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      )}

      {/* 4 Reconciled Daily Summary KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-3xl border border-slate-200/80 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm font-semibold text-slate-600 dark:text-slate-400">
              Completed transactions
            </p>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300">
              <Receipt className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-3 text-3xl font-extrabold tracking-tight text-slate-950 tabular-nums dark:text-slate-100">
            {summary.completedTransactions.toLocaleString('en-GH')}
          </p>
          <p className="mt-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
            {summary.voidedTransactions > 0
              ? `Excludes ${summary.voidedTransactions} canceled ${summary.voidedTransactions === 1 ? 'sale' : 'sales'}`
              : 'Cash, MoMo, Card & Credit'}
          </p>
        </div>

        <div className="rounded-3xl border border-slate-200/80 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm font-semibold text-slate-600 dark:text-slate-400">
              Total units sold
            </p>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-700 dark:bg-sky-950/70 dark:text-sky-300">
              <Package className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-3 text-3xl font-extrabold tracking-tight text-slate-950 tabular-nums dark:text-slate-100">
            {summary.totalUnitsSold.toLocaleString('en-GH')}
          </p>
          <p className="mt-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
            Sum of completed sale items
          </p>
        </div>

        <div className="rounded-3xl border border-slate-200/80 bg-gradient-to-br from-white via-white to-teal-50/80 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:from-slate-900 dark:via-slate-900 dark:to-teal-950/40">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm font-semibold text-slate-600 dark:text-slate-400">
              Medicine sales revenue
            </p>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-teal-700 dark:bg-teal-950/80 dark:text-teal-300">
              <Banknote className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-3 text-3xl font-extrabold tracking-tight text-slate-950 tabular-nums dark:text-slate-100">
            {formatGHS(summary.totalRevenue)}
          </p>
          <div className="mt-1.5 space-y-0.5 text-xs font-medium text-slate-500 dark:text-slate-400">
            {summary.creditSalesTotal > 0 ? (
              <>
                <p className="tabular-nums">
                  Gross sales • Collected: <span className="font-bold text-emerald-700 dark:text-emerald-300">{formatGHS(summary.collectedTotal)}</span>
                </p>
                <p className="tabular-nums">
                  Credit issued: {formatGHS(summary.creditSalesTotal)}
                  {summary.creditUnpaid > 0 ? ` (${formatGHS(summary.creditUnpaid)} unpaid)` : ' (paid)'}
                </p>
              </>
            ) : (
              <p>Gross &amp; collected sales (no credit issued)</p>
            )}
          </div>
        </div>

        <div className="rounded-3xl border border-slate-200/80 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm font-semibold text-slate-600 dark:text-slate-400">
              Distinct medicines sold
            </p>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300">
              <Pill className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-3 text-3xl font-extrabold tracking-tight text-slate-950 tabular-nums dark:text-slate-100">
            {summary.distinctMedicinesSold.toLocaleString('en-GH')}
          </p>
          <p className="mt-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
            Grouped across batches
          </p>
        </div>
      </div>

      {/* Daily Medicine Sales Breakdown Container */}
      <section className="overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-col gap-3 px-5 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
                Daily Medicine Sales Summary
              </h2>
              {loading && (
                <Loader2
                  className="h-4 w-4 animate-spin text-teal-600 dark:text-teal-400"
                  aria-label="Refreshing daily summary"
                />
              )}
            </div>
            <p className="mt-0.5 text-sm font-medium text-slate-500 dark:text-slate-400">
              Sorted by quantity sold (highest first) • Multiple batches combined per medicine.
            </p>
          </div>

          {summary.rows.length > 0 && (
            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={medicineSearch}
                onChange={(e) => setMedicineSearch(e.target.value)}
                placeholder="Filter medicine..."
                aria-label="Filter medicines in daily summary"
                className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-9 text-sm font-medium text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
              />
              {medicineSearch && (
                <button
                  type="button"
                  onClick={() => setMedicineSearch('')}
                  aria-label="Clear daily summary filter"
                  className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
        </div>

        {loading && summary.rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 border-t border-slate-100 px-6 py-16 text-center dark:border-slate-800">
            <Loader2 className="h-7 w-7 animate-spin text-teal-600 dark:text-teal-400" />
            <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">
              Loading daily medicine sales for {formatDate(selectedDate)}...
            </p>
          </div>
        ) : summary.rows.length === 0 ? (
          <div className="border-t border-slate-100 px-6 py-16 text-center dark:border-slate-800">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500">
              <Pill className="h-6 w-6" />
            </div>
            <p className="text-base font-bold text-slate-700 dark:text-slate-200">
              No completed medicine sales on {formatDate(selectedDate)}
            </p>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              {summary.voidedTransactions > 0
                ? `${summary.voidedTransactions} canceled ${summary.voidedTransactions === 1 ? 'transaction was' : 'transactions were'} recorded on this date and excluded from totals.`
                : 'Choose another date or complete a sale in POS to see medicine totals here.'}
            </p>
          </div>
        ) : visibleRows.length === 0 ? (
          <div className="border-t border-slate-100 px-6 py-12 text-center dark:border-slate-800">
            <p className="text-base font-bold text-slate-700 dark:text-slate-200">
              No medicines match &ldquo;{medicineSearch.trim()}&rdquo;
            </p>
            <button
              type="button"
              onClick={() => setMedicineSearch('')}
              className="mt-3 inline-flex min-h-10 items-center justify-center rounded-xl bg-teal-50 px-4 text-xs font-extrabold text-teal-800 ring-1 ring-teal-200 transition hover:bg-teal-100 dark:bg-teal-950/70 dark:text-teal-300 dark:ring-teal-800/70"
            >
              Clear filter
            </button>
          </div>
        ) : (
          <>
            {/* Desktop Table (md+) */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <thead className="border-y border-slate-100 bg-slate-50/70 text-xs font-bold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-400">
                  <tr>
                    <th className="px-6 py-3.5">Medicine</th>
                    <th className="px-4 py-3.5 text-right">Transactions</th>
                    <th className="px-4 py-3.5 text-right">Quantity Sold</th>
                    <th className="px-6 py-3.5 text-right">Sales Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {visibleRows.map((row) => (
                    <tr
                      key={row.key}
                      className="transition hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                    >
                      <td className="px-6 py-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-slate-900 dark:text-slate-100">
                            {row.medicineName}
                          </span>
                          {row.batchCount > 1 && (
                            <span className="inline-flex items-center gap-1 rounded-md bg-teal-50 px-2 py-0.5 text-[11px] font-bold text-teal-800 ring-1 ring-teal-200/70 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/60">
                              <Layers className="h-3 w-3" />
                              {row.batchCount} batches
                            </span>
                          )}
                        </div>
                        {row.genericName &&
                          row.genericName.toLowerCase() !== row.medicineName.toLowerCase() && (
                            <p className="mt-0.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                              {row.genericName}
                            </p>
                          )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-4 text-right font-semibold text-slate-700 tabular-nums dark:text-slate-300">
                        {row.transactionCount.toLocaleString('en-GH')}
                      </td>
                      <td className="whitespace-nowrap px-4 py-4 text-right font-extrabold text-slate-900 tabular-nums dark:text-slate-100">
                        {row.quantitySold.toLocaleString('en-GH')}
                      </td>
                      <td className="whitespace-nowrap px-6 py-4 text-right font-extrabold text-teal-800 tabular-nums dark:text-teal-300">
                        {formatGHS(row.salesRevenue)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                {!medicineSearch.trim() && (
                  <tfoot className="border-t-2 border-slate-200 bg-slate-50/80 dark:border-slate-700 dark:bg-slate-800/60">
                    <tr>
                      <td className="px-6 py-3.5 text-xs font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                        Day Total ({summary.distinctMedicinesSold}{' '}
                        {summary.distinctMedicinesSold === 1 ? 'medicine' : 'medicines'})
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-right text-xs font-extrabold text-slate-700 tabular-nums dark:text-slate-300">
                        {summary.completedTransactions.toLocaleString('en-GH')} receipts
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-right text-sm font-extrabold text-slate-950 tabular-nums dark:text-slate-100">
                        {summary.totalUnitsSold.toLocaleString('en-GH')}
                      </td>
                      <td className="whitespace-nowrap px-6 py-3.5 text-right text-sm font-extrabold text-teal-800 tabular-nums dark:text-teal-300">
                        {formatGHS(summary.totalRevenue)}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>

            {/* Mobile Card List (< md) */}
            <div className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800 md:hidden">
              {visibleRows.map((row) => (
                <div key={row.key} className="space-y-2.5 px-5 py-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 dark:text-slate-100">
                        {row.medicineName}
                      </p>
                      {row.genericName &&
                        row.genericName.toLowerCase() !== row.medicineName.toLowerCase() && (
                          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                            {row.genericName}
                          </p>
                        )}
                    </div>
                    <p className="shrink-0 text-base font-extrabold text-teal-800 tabular-nums dark:text-teal-300">
                      {formatGHS(row.salesRevenue)}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-600 tabular-nums dark:text-slate-300">
                    <span className="rounded-lg bg-slate-100 px-2.5 py-1 dark:bg-slate-800">
                      {row.quantitySold.toLocaleString('en-GH')} sold
                    </span>
                    <span className="rounded-lg bg-slate-100 px-2.5 py-1 dark:bg-slate-800">
                      {row.transactionCount.toLocaleString('en-GH')}{' '}
                      {row.transactionCount === 1 ? 'transaction' : 'transactions'}
                    </span>
                    {row.batchCount > 1 && (
                      <span className="inline-flex items-center gap-1 rounded-lg bg-teal-50 px-2 py-1 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300">
                        <Layers className="h-3 w-3" />
                        {row.batchCount} batches
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
