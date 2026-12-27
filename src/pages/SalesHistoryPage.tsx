import { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Banknote,
  Calendar,
  CreditCard,
  History,
  Receipt,
  Smartphone,
  User,
  Wallet,
} from 'lucide-react';
import { ReceiptModal } from '../components/ReceiptModal';
import {
  formatGHS,
  getStartOfMonth,
  getStartOfWeek,
  isSameLocalDay,
} from '../lib/format';
import { isSupabaseConfigured } from '../lib/supabase';
import type { Patient, PharmacyProfile, Sale } from '../types';

type DateRangeFilter = 'today' | 'week' | 'month';

interface SalesHistoryPageProps {
  profile: PharmacyProfile;
  sales: Sale[];
  patients: Patient[];
  onRefresh: () => Promise<void>;
}

const FILTER_OPTIONS: Array<{ id: DateRangeFilter; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'This Week' },
  { id: 'month', label: 'This Month' },
];

function formatRangeLabel(filter: DateRangeFilter, now: Date): string {
  const shortDate = (d: Date, includeYear = false) =>
    d.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      ...(includeYear ? { year: 'numeric' } : {}),
    });

  if (filter === 'today') {
    return shortDate(now, true);
  }

  if (filter === 'week') {
    const start = getStartOfWeek(now);
    const sameYear = start.getFullYear() === now.getFullYear();
    return `${shortDate(start, !sameYear)} – ${shortDate(now, true)}`;
  }

  const start = getStartOfMonth(now);
  return `${shortDate(start)} – ${shortDate(now, true)}`;
}

function splitDateTime(isoStr: string): { date: string; time: string } {
  const d = new Date(isoStr);
  return {
    date: d.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }),
    time: d.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }),
  };
}

function getMethodMeta(method: Sale['payment_method']) {
  switch (method) {
    case 'MTN MoMo':
      return {
        icon: Smartphone,
        className:
          'bg-amber-50 text-amber-800 ring-1 ring-amber-200/70 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/60',
      };
    case 'Telecel Cash':
      return {
        icon: Smartphone,
        className:
          'bg-rose-50 text-rose-700 ring-1 ring-rose-200/70 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/60',
      };
    case 'Card':
      return {
        icon: CreditCard,
        className:
          'bg-sky-50 text-sky-700 ring-1 ring-sky-200/70 dark:bg-sky-950/60 dark:text-sky-300 dark:ring-sky-800/60',
      };
    case 'Credit':
      return {
        icon: Wallet,
        className:
          'bg-violet-50 text-violet-700 ring-1 ring-violet-200/70 dark:bg-violet-950/60 dark:text-violet-300 dark:ring-violet-800/60',
      };
    default:
      return {
        icon: Banknote,
        className:
          'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/60',
      };
  }
}

export function SalesHistoryPage({
  profile,
  sales,
  patients,
  onRefresh,
}: SalesHistoryPageProps) {
  const [filter, setFilter] = useState<DateRangeFilter>('week');
  const [selectedSale, setSelectedSale] = useState<Sale | null>(null);

  const summary = useMemo(() => {
    const now = new Date();
    const endOfToday = new Date(now);
    endOfToday.setHours(23, 59, 59, 999);
    const weekStart = getStartOfWeek(now);
    const monthStart = getStartOfMonth(now);

    const filtered = sales
      .filter((sale) => {
        if (filter === 'today') return isSameLocalDay(sale.created_at, now);
        const saleDate = new Date(sale.created_at);
        if (saleDate > endOfToday) return false;
        if (filter === 'week') return saleDate >= weekStart;
        return saleDate >= monthStart;
      })
      .sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
      );

    // Exclude canceled/voided sales from totals while keeping them visible for audit trail
    const completed = filtered.filter((s) => s.status !== 'voided');
    const totalRevenue = completed.reduce((sum, s) => sum + s.total_amount, 0);
    const creditSales = completed.filter((s) => s.is_credit);
    const creditTotal = creditSales.reduce((sum, s) => sum + s.total_amount, 0);
    const creditUnpaid = creditSales.reduce(
      (sum, s) => sum + Math.max(0, s.total_amount - s.credit_paid),
      0
    );

    return {
      rangeLabel: formatRangeLabel(filter, now),
      filtered,
      totalRevenue,
      transactionCount: completed.length,
      creditCount: creditSales.length,
      creditTotal,
      creditUnpaid,
    };
  }, [sales, filter]);

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div>
        <p className="text-xs font-extrabold uppercase tracking-[0.06em] text-teal-700 dark:text-teal-400">
          {isSupabaseConfigured ? 'PHARMACY WORKSPACE' : 'PHARMACY WORKSPACE · DEMO'}
        </p>
        <h1 className="mt-1 text-3xl font-extrabold tracking-tight text-slate-950 dark:text-slate-100 sm:text-4xl">
          Sales History
        </h1>
        <p className="mt-1 text-sm font-medium text-slate-500 dark:text-slate-400">
          Find past transactions and open their receipts.
        </p>
      </div>

      {/* Unified Date Range & Period Filter Bar */}
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200/80 bg-white px-4 py-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:items-center sm:justify-between sm:px-5 sm:py-3.5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-50/90 text-teal-800 dark:bg-teal-950/70 dark:text-teal-300">
            <Calendar className="h-4.5 w-4.5" />
          </div>
          <p className="text-sm font-extrabold tracking-tight text-slate-900 tabular-nums dark:text-slate-100 sm:text-[15px]">
            {summary.rangeLabel}
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Sales date range"
          className="grid grid-cols-3 gap-1 rounded-2xl bg-slate-100/90 p-1.5 dark:bg-slate-800 sm:flex sm:w-auto sm:items-center"
        >
          {FILTER_OPTIONS.map((opt) => {
            const active = filter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(opt.id)}
                className={`min-h-10 whitespace-nowrap rounded-xl px-4 text-sm font-bold transition ${
                  active
                    ? 'bg-white text-teal-800 shadow-sm ring-1 ring-slate-200/70 dark:bg-slate-900 dark:text-teal-300 dark:ring-slate-700'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 3 Minimal Airy KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {/* Total sales */}
        <div className="rounded-3xl border border-slate-200/80 bg-gradient-to-br from-white via-white to-teal-50/80 p-6 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:from-slate-900 dark:via-slate-900 dark:to-teal-950/40">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm font-semibold text-slate-600 dark:text-slate-400">
              Total sales
            </p>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-teal-50 text-teal-700 dark:bg-teal-950/80 dark:text-teal-300">
              <Banknote className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-4 text-3xl font-extrabold tracking-tight text-slate-950 tabular-nums dark:text-slate-100">
            {formatGHS(summary.totalRevenue)}
          </p>
          <p className="mt-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            Includes sales on credit
          </p>
        </div>

        {/* Transactions */}
        <div className="rounded-3xl border border-slate-200/80 bg-white p-6 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm font-semibold text-slate-600 dark:text-slate-400">
              Transactions
            </p>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300">
              <Receipt className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-4 text-3xl font-extrabold tracking-tight text-slate-950 tabular-nums dark:text-slate-100">
            {summary.transactionCount}
          </p>
          <p className="mt-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            Receipts in this period
          </p>
        </div>

        {/* Sales on credit */}
        <div className="rounded-3xl border border-slate-200/80 bg-white p-6 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm font-semibold text-slate-600 dark:text-slate-400">
              Sales on credit
            </p>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-700 dark:bg-violet-950/70 dark:text-violet-300">
              <Wallet className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-4 text-3xl font-extrabold tracking-tight text-slate-950 tabular-nums dark:text-slate-100">
            {formatGHS(summary.creditTotal)}
          </p>
          <p className="mt-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            {summary.creditUnpaid > 0
              ? `${formatGHS(summary.creditUnpaid)} unpaid in this period`
              : 'Credit issued in this period'}
          </p>
        </div>
      </div>

      {/* Unified Transactions Container */}
      <section className="overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
        {/* Container Header */}
        <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-5 sm:px-6">
          <div>
            <h2 className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
              Transactions
            </h2>
            <p className="mt-0.5 text-sm font-medium text-slate-500 dark:text-slate-400">
              Open a receipt to see what was sold or cancel it.
            </p>
          </div>
          <span className="rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            Newest first
          </span>
        </div>

        {summary.filtered.length === 0 ? (
          <div className="border-t border-slate-100 px-6 py-16 text-center dark:border-slate-800">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500">
              <History className="h-6 w-6" />
            </div>
            <p className="text-base font-bold text-slate-700 dark:text-slate-200">
              No sales in this period
            </p>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Completed sales for {summary.rangeLabel} will appear here.
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table View (md+) */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <thead className="border-y border-slate-100 bg-slate-50/70 text-xs font-bold text-slate-500 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-400">
                  <tr>
                    <th className="px-6 py-3.5">Patient</th>
                    <th className="px-4 py-3.5">Date &amp; time</th>
                    <th className="px-4 py-3.5">Payment</th>
                    <th className="px-4 py-3.5 text-right">Total</th>
                    <th className="px-6 py-3.5 text-right">Receipt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {summary.filtered.map((sale) => {
                    const methodMeta = getMethodMeta(sale.payment_method);
                    const MethodIcon = methodMeta.icon;
                    const dt = splitDateTime(sale.created_at);
                    const isVoided = sale.status === 'voided';
                    const balanceDue =
                      sale.is_credit && !isVoided
                        ? Math.max(0, sale.total_amount - sale.credit_paid)
                        : 0;

                    return (
                      <tr
                        key={sale.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => setSelectedSale(sale)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedSale(sale);
                          }
                        }}
                        className={`group transition hover:bg-slate-50/90 focus:bg-teal-50/40 focus:outline-none dark:hover:bg-slate-800/50 dark:focus:bg-slate-800/70 ${
                          isVoided ? 'opacity-70' : ''
                        }`}
                      >
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-3.5">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                              <User className="h-5 w-5" />
                            </div>
                            <span className="font-bold text-slate-900 dark:text-slate-100">
                              {sale.patient_name}
                            </span>
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-4 tabular-nums">
                          <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                            {dt.date}
                          </p>
                          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                            {dt.time}
                          </p>
                        </td>
                        <td className="px-4 py-4">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold ${methodMeta.className}`}
                            >
                              <MethodIcon className="h-3.5 w-3.5" />
                              {sale.payment_method}
                            </span>
                            {isVoided ? (
                              <span className="rounded-lg bg-red-100 px-2 py-1 text-[11px] font-bold text-red-700 ring-1 ring-red-200/80 dark:bg-red-950/60 dark:text-red-300 dark:ring-red-800/60">
                                Canceled
                              </span>
                            ) : (
                              <>
                                {sale.is_credit && balanceDue > 0 && (
                                  <span className="rounded-lg bg-red-50 px-2 py-1 text-[11px] font-bold text-red-700 ring-1 ring-red-200/70 dark:bg-red-950/60 dark:text-red-300 dark:ring-red-800/60">
                                    Owes {formatGHS(balanceDue)}
                                  </span>
                                )}
                                {sale.is_credit && balanceDue === 0 && (
                                  <span className="rounded-lg bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/60">
                                    Paid
                                  </span>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                        <td
                          className={`whitespace-nowrap px-4 py-4 text-right font-extrabold tabular-nums ${
                            isVoided
                              ? 'text-slate-400 line-through dark:text-slate-500'
                              : 'text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {formatGHS(sale.total_amount)}
                        </td>
                        <td className="whitespace-nowrap px-6 py-4 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedSale(sale);
                            }}
                            className="inline-flex items-center gap-1 text-sm font-bold text-teal-800 transition hover:text-teal-600 dark:text-teal-300 dark:hover:text-teal-200"
                          >
                            View receipt
                            <ArrowUpRight className="h-4 w-4 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile List View (< md) */}
            <div className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800 md:hidden">
              {summary.filtered.map((sale) => {
                const methodMeta = getMethodMeta(sale.payment_method);
                const MethodIcon = methodMeta.icon;
                const dt = splitDateTime(sale.created_at);
                const isVoided = sale.status === 'voided';
                const balanceDue =
                  sale.is_credit && !isVoided
                    ? Math.max(0, sale.total_amount - sale.credit_paid)
                    : 0;

                return (
                  <button
                    key={sale.id}
                    type="button"
                    onClick={() => setSelectedSale(sale)}
                    className={`flex w-full flex-col gap-3 px-5 py-4 text-left transition hover:bg-slate-50 active:bg-slate-100 dark:hover:bg-slate-800/50 dark:active:bg-slate-800 ${
                      isVoided ? 'opacity-70' : ''
                    }`}
                  >
                    <div className="flex w-full items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                          <User className="h-5 w-5" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-base font-bold text-slate-900 dark:text-slate-100">
                            {sale.patient_name}
                          </p>
                          <p className="text-xs font-medium text-slate-500 tabular-nums dark:text-slate-400">
                            {dt.date} • {dt.time}
                          </p>
                        </div>
                      </div>
                      <p
                        className={`shrink-0 text-base font-extrabold tabular-nums ${
                          isVoided
                            ? 'text-slate-400 line-through dark:text-slate-500'
                            : 'text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        {formatGHS(sale.total_amount)}
                      </p>
                    </div>

                    <div className="flex w-full flex-wrap items-center justify-between gap-2 pl-13">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-bold ${methodMeta.className}`}
                        >
                          <MethodIcon className="h-3.5 w-3.5" />
                          {sale.payment_method}
                        </span>
                        {isVoided ? (
                          <span className="rounded-lg bg-red-100 px-2 py-0.5 text-[11px] font-bold text-red-700 ring-1 ring-red-200/80 dark:bg-red-950/60 dark:text-red-300">
                            Canceled
                          </span>
                        ) : (
                          sale.is_credit &&
                          balanceDue > 0 && (
                            <span className="rounded-lg bg-red-50 px-2 py-0.5 text-[11px] font-bold text-red-700 ring-1 ring-red-200/70 dark:bg-red-950/60 dark:text-red-300">
                              Owes {formatGHS(balanceDue)}
                            </span>
                          )
                        )}
                      </div>

                      <span className="inline-flex items-center gap-1 text-xs font-bold text-teal-800 dark:text-teal-300">
                        View receipt
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </section>

      {selectedSale && (
        <ReceiptModal
          sale={selectedSale}
          profile={profile}
          patients={patients}
          onClose={() => setSelectedSale(null)}
          onSaleVoided={async (updated) => {
            setSelectedSale(updated);
            await onRefresh();
          }}
          title="Receipt Copy"
        />
      )}
    </div>
  );
}
