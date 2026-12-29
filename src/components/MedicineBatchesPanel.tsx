import {
  AlertTriangle,
  Calendar,
  Clock,
  Layers,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Truck,
} from 'lucide-react';
import {
  formatDate,
  formatGHS,
  getDaysUntilExpiry,
  getExpiryStatus,
} from '../lib/format';
import type { Medicine, MedicineBatch } from '../types';

interface MedicineBatchesPanelProps {
  medicine: Medicine;
  batches: MedicineBatch[];
  usingFallback?: boolean;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
}

export function MedicineBatchesPanel({
  medicine,
  batches,
  usingFallback = false,
  loading = false,
  error = '',
  onRetry,
}: MedicineBatchesPanelProps) {
  const sortedBatches = [...batches].sort((a, b) => {
    const expCmp = a.expiry_date.localeCompare(b.expiry_date);
    if (expCmp !== 0) return expCmp;
    return a.created_at.localeCompare(b.created_at);
  });

  const totalRemaining = sortedBatches.reduce(
    (sum, b) => sum + b.quantity_remaining,
    0
  );
  const hasMismatch =
    !loading &&
    !error &&
    !usingFallback &&
    sortedBatches.length > 0 &&
    totalRemaining !== medicine.stock_quantity;

  return (
    <div className="space-y-2.5 rounded-2xl border border-teal-200/80 bg-teal-50/40 p-3 dark:border-teal-800/60 dark:bg-teal-950/25">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-teal-800 dark:text-teal-300">
          <Layers className="h-3.5 w-3.5" />
          {loading
            ? 'Loading Batches...'
            : error
              ? 'Batch Records Unavailable'
              : `${sortedBatches.length} ${sortedBatches.length === 1 ? 'Batch' : 'Batches'}`}
        </span>
        {!loading && !error && (
          <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-extrabold text-slate-900 ring-1 ring-teal-200/80 tabular-nums dark:bg-slate-900 dark:text-slate-100 dark:ring-teal-800/70">
            Total: {totalRemaining}
          </span>
        )}
      </div>

      {usingFallback && !loading && !error && (
        <p className="rounded-xl bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-200/80 dark:bg-amber-950/50 dark:text-amber-200 dark:ring-amber-800/70">
          Showing current medicine batch (apply V2.03.01 migration to enable multi-batch records).
        </p>
      )}

      {hasMismatch && (
        <p className="flex items-start gap-1.5 rounded-xl bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-200/80 dark:bg-amber-950/50 dark:text-amber-200 dark:ring-amber-800/70">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>
            Batch total ({totalRemaining}) differs from medicine stock ({medicine.stock_quantity}). Please refresh or reconcile stock.
          </span>
        </p>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-3 text-xs font-semibold text-slate-600 dark:text-slate-300">
          <Loader2 className="h-4 w-4 animate-spin text-teal-600 dark:text-teal-400" />
          Loading batch records...
        </div>
      ) : error ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50/90 px-3 py-2.5 text-xs text-red-800 dark:border-red-800/70 dark:bg-red-950/50 dark:text-red-200">
          <div className="flex items-start gap-1.5 font-semibold">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" />
            <span>Could not load batch records: {error}</span>
          </div>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-extrabold text-red-700 ring-1 ring-red-200 transition hover:bg-red-100 dark:bg-slate-900 dark:text-red-300 dark:ring-red-800/80 dark:hover:bg-red-950"
            >
              <RefreshCw className="h-3 w-3" />
              Retry
            </button>
          )}
        </div>
      ) : sortedBatches.length === 0 ? (
        <p className="py-2 text-center text-xs font-medium text-slate-500 dark:text-slate-400">
          No batch records found for this medicine yet.
        </p>
      ) : (
        <div className="space-y-2">
          {sortedBatches.map((batch) => {
            const status = getExpiryStatus(batch.expiry_date);
            const daysLeft = getDaysUntilExpiry(batch.expiry_date);
            const isEmpty = batch.quantity_remaining <= 0;

            return (
              <div
                key={batch.id}
                className={`rounded-xl border p-2.5 text-xs ${
                  status === 'expired'
                    ? 'border-red-300 bg-red-50/80 dark:border-red-800/80 dark:bg-red-950/40'
                    : status === 'expiring'
                      ? 'border-orange-300 bg-orange-50/70 dark:border-orange-800/80 dark:bg-orange-950/35'
                      : 'border-slate-200/90 bg-white dark:border-slate-800 dark:bg-slate-900'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono font-extrabold text-slate-900 dark:text-slate-100">
                      {batch.batch_number}
                    </span>
                    {batch.is_opening_balance && (
                      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        Opening
                      </span>
                    )}
                    {status === 'expired' && (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-bold text-white">
                        <ShieldAlert className="h-3 w-3" />
                        Expired
                      </span>
                    )}
                    {status === 'expiring' && (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-orange-500 px-2 py-0.5 text-[10px] font-bold text-white">
                        <Clock className="h-3 w-3" />
                        {daysLeft === 0 ? 'Today' : `${daysLeft}d left`}
                      </span>
                    )}
                    {status === 'ok' && !isEmpty && (
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70">
                        Good
                      </span>
                    )}
                  </div>

                  <span
                    className={`rounded-lg px-2 py-0.5 text-[11px] font-extrabold tabular-nums ${
                      isEmpty
                        ? 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                        : 'bg-teal-100 text-teal-900 dark:bg-teal-950/80 dark:text-teal-200'
                    }`}
                  >
                    {batch.quantity_remaining} left
                  </span>
                </div>

                <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] sm:grid-cols-3">
                  <span
                    className={`inline-flex items-center gap-1 font-semibold tabular-nums ${
                      status === 'expired'
                        ? 'text-red-700 dark:text-red-300'
                        : status === 'expiring'
                          ? 'text-orange-700 dark:text-orange-300'
                          : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    <Calendar className="h-3 w-3 shrink-0" />
                    {formatDate(batch.expiry_date)}
                  </span>
                  <span className="font-semibold text-slate-600 tabular-nums dark:text-slate-300">
                    Cost:{' '}
                    <strong className="text-slate-800 dark:text-slate-100">
                      {formatGHS(batch.unit_cost)}
                    </strong>
                  </span>
                  <span className="font-semibold text-slate-600 tabular-nums dark:text-slate-300">
                    Sell:{' '}
                    <strong className="text-teal-700 dark:text-teal-300">
                      {formatGHS(batch.selling_price)}
                    </strong>
                  </span>
                </div>

                {batch.supplier_name && (
                  <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    <Truck className="h-3 w-3 shrink-0" />
                    {batch.supplier_name}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
