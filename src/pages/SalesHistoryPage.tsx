import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Banknote,
  BarChart3,
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CreditCard,
  History,
  Pill,
  Receipt,
  Search,
  Smartphone,
  User,
  Wallet,
  X,
} from 'lucide-react';
import { DailySalesSummaryView } from '../components/DailySalesSummaryView';
import { ReceiptModal } from '../components/ReceiptModal';
import {
  formatGHS,
  getStartOfMonth,
  getStartOfWeek,
} from '../lib/format';
import {
  buildTransactionMedicineSummary,
  filterSalesHistory,
  formatUnitsLabel,
  paginateItems,
  type SalesDateRangeFilter,
} from '../lib/salesAnalytics';
import { isSupabaseConfigured } from '../lib/supabase';
import type { Patient, PaymentMethod, PharmacyProfile, Sale } from '../types';

type SalesHistoryTab = 'transactions' | 'daily-summary';

interface SalesHistoryPageProps {
  profile: PharmacyProfile;
  sales: Sale[];
  patients: Patient[];
  onRefresh: () => Promise<void>;
}

const FILTER_OPTIONS: Array<{ id: SalesDateRangeFilter; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'This Week' },
  { id: 'month', label: 'This Month' },
];

const PAYMENT_FILTER_OPTIONS: Array<{ value: PaymentMethod | 'all'; label: string }> = [
  { value: 'all', label: 'All Payments' },
  { value: 'Cash', label: 'Cash' },
  { value: 'MTN MoMo', label: 'MTN MoMo' },
  { value: 'Telecel Cash', label: 'Telecel Cash' },
  { value: 'Card', label: 'Card' },
  { value: 'Credit', label: 'Credit' },
];

const TRANSACTIONS_PAGE_SIZE = 20;

function formatRangeLabel(filter: SalesDateRangeFilter, now: Date): string {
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
  const [activeTab, setActiveTab] = useState<SalesHistoryTab>('transactions');
  const [filter, setFilter] = useState<SalesDateRangeFilter>('week');
  const [medicineQuery, setMedicineQuery] = useState('');
  const [paymentFilter, setPaymentFilter] = useState<PaymentMethod | 'all'>('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [expandedSaleIds, setExpandedSaleIds] = useState<Set<string>>(() => new Set());
  const [selectedSale, setSelectedSale] = useState<Sale | null>(null);
  const [summaryRefreshKey, setSummaryRefreshKey] = useState(0);

  // Reset pagination whenever filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [filter, medicineQuery, paymentFilter]);

  const toggleExpandedSale = (saleId: string) => {
    setExpandedSaleIds((prev) => {
      const next = new Set(prev);
      if (next.has(saleId)) {
        next.delete(saleId);
      } else {
        next.add(saleId);
      }
      return next;
    });
  };

  const summary = useMemo(() => {
    const now = new Date();
    const filtered = filterSalesHistory(sales, {
      dateFilter: filter,
      medicineQuery,
      paymentFilter,
      referenceNow: now,
    });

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
  }, [sales, filter, medicineQuery, paymentFilter]);

  const pagination = useMemo(
    () => paginateItems(summary.filtered, currentPage, TRANSACTIONS_PAGE_SIZE),
    [summary.filtered, currentPage]
  );

  const hasActiveSearchOrPayment =
    medicineQuery.trim().length > 0 || paymentFilter !== 'all';

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-extrabold uppercase tracking-[0.06em] text-teal-700 dark:text-teal-400">
            {isSupabaseConfigured ? 'PHARMACY WORKSPACE' : 'PHARMACY WORKSPACE · DEMO'}
          </p>
          <h1 className="mt-1 text-3xl font-extrabold tracking-tight text-slate-950 dark:text-slate-100 sm:text-4xl">
            Sales History
          </h1>
          <p className="mt-1 text-sm font-medium text-slate-500 dark:text-slate-400">
            Review past transactions, search medicines sold, and view daily medicine summaries.
          </p>
        </div>

        {/* View Switcher: Transactions | Daily Medicine Summary */}
        <div
          role="tablist"
          aria-label="Sales history views"
          className="inline-grid w-full grid-cols-2 gap-1 rounded-2xl bg-white p-1.5 shadow-xs ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800 sm:w-auto"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'transactions'}
            onClick={() => setActiveTab('transactions')}
            className={`flex min-h-10 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 text-sm font-extrabold transition ${
              activeTab === 'transactions'
                ? 'bg-teal-700 text-white shadow-xs dark:bg-teal-600'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
            }`}
          >
            <Receipt className="h-4 w-4" />
            Transactions
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'daily-summary'}
            onClick={() => setActiveTab('daily-summary')}
            className={`flex min-h-10 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 text-sm font-extrabold transition ${
              activeTab === 'daily-summary'
                ? 'bg-teal-700 text-white shadow-xs dark:bg-teal-600'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
            }`}
          >
            <BarChart3 className="h-4 w-4" />
            Daily Summary
          </button>
        </div>
      </div>

      {activeTab === 'daily-summary' ? (
        <DailySalesSummaryView
          workspaceSales={sales}
          refreshKey={summaryRefreshKey}
        />
      ) : (
        <>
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
                {hasActiveSearchOrPayment
                  ? 'Matching completed transactions'
                  : 'Includes sales on credit'}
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
                {hasActiveSearchOrPayment
                  ? 'Matching receipts in this period'
                  : 'Receipts in this period'}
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
            {/* Container Header + Medicine Search & Payment Filter */}
            <div className="space-y-4 px-5 py-5 sm:px-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
                    Transactions
                  </h2>
                  <p className="mt-0.5 text-sm font-medium text-slate-500 dark:text-slate-400">
                    Open a receipt to see full details, share on WhatsApp, or cancel a sale.
                  </p>
                </div>
                <span className="rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  Newest first
                </span>
              </div>

              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-teal-700 dark:text-teal-400" />
                  <input
                    type="search"
                    value={medicineQuery}
                    onChange={(e) => setMedicineQuery(e.target.value)}
                    placeholder="Search by medicine name (e.g. Paracetamol)..."
                    aria-label="Search transactions by medicine name"
                    className="h-11 w-full rounded-2xl border border-slate-200 bg-slate-50 pl-10 pr-10 text-sm font-medium text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                  />
                  {medicineQuery && (
                    <button
                      type="button"
                      onClick={() => setMedicineQuery('')}
                      aria-label="Clear medicine search"
                      className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-100"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <select
                    value={paymentFilter}
                    onChange={(e) =>
                      setPaymentFilter(e.target.value as PaymentMethod | 'all')
                    }
                    aria-label="Filter by payment method"
                    className="h-11 flex-1 rounded-2xl border border-slate-200 bg-slate-50 px-3.5 text-xs font-bold text-slate-800 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900 sm:w-44 sm:flex-none"
                  >
                    {PAYMENT_FILTER_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>

                  {hasActiveSearchOrPayment && (
                    <button
                      type="button"
                      onClick={() => {
                        setMedicineQuery('');
                        setPaymentFilter('all');
                      }}
                      className="min-h-11 shrink-0 rounded-2xl border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-white"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>
            </div>

            {summary.filtered.length === 0 ? (
              <div className="border-t border-slate-100 px-6 py-16 text-center dark:border-slate-800">
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500">
                  <History className="h-6 w-6" />
                </div>
                <p className="text-base font-bold text-slate-700 dark:text-slate-200">
                  {hasActiveSearchOrPayment
                    ? 'No matching transactions found'
                    : 'No sales in this period'}
                </p>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  {medicineQuery.trim()
                    ? `No transactions in ${summary.rangeLabel} included "${medicineQuery.trim()}".`
                    : paymentFilter !== 'all'
                      ? `No ${paymentFilter} transactions recorded in ${summary.rangeLabel}.`
                      : `Completed sales for ${summary.rangeLabel} will appear here.`}
                </p>
                {hasActiveSearchOrPayment && (
                  <button
                    type="button"
                    onClick={() => {
                      setMedicineQuery('');
                      setPaymentFilter('all');
                    }}
                    className="mt-4 inline-flex min-h-10 items-center justify-center rounded-xl bg-teal-50 px-4 text-xs font-extrabold text-teal-800 ring-1 ring-teal-200 transition hover:bg-teal-100 dark:bg-teal-950/70 dark:text-teal-300 dark:ring-teal-800/70"
                  >
                    Clear filters
                  </button>
                )}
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
                        <th className="px-4 py-3.5">Payment &amp; Medicines</th>
                        <th className="px-4 py-3.5 text-right">Total</th>
                        <th className="px-6 py-3.5 text-right">Receipt</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {pagination.items.map((sale) => {
                        const methodMeta = getMethodMeta(sale.payment_method);
                        const MethodIcon = methodMeta.icon;
                        const dt = splitDateTime(sale.created_at);
                        const isVoided = sale.status === 'voided';
                        const balanceDue =
                          sale.is_credit && !isVoided
                            ? Math.max(0, sale.total_amount - sale.credit_paid)
                            : 0;
                        const medSummary = buildTransactionMedicineSummary(sale);
                        const isExpanded = expandedSaleIds.has(sale.id);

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
                            className={`group align-top transition hover:bg-slate-50/90 focus:bg-teal-50/40 focus:outline-none dark:hover:bg-slate-800/50 dark:focus:bg-slate-800/70 ${
                              isVoided ? 'opacity-70' : ''
                            }`}
                          >
                            <td className="px-6 py-4">
                              <div className="flex items-start gap-3.5">
                                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                                  <User className="h-5 w-5" />
                                </div>
                                <div className="min-w-0">
                                  <p className="font-bold text-slate-900 dark:text-slate-100">
                                    {sale.patient_name}
                                  </p>
                                  <p className="mt-0.5 font-mono text-[11px] font-medium text-slate-400 tabular-nums dark:text-slate-500">
                                    {sale.receipt_number}
                                  </p>
                                </div>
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

                              {/* Medicine Summary Immediately Below Payment Method */}
                              {medSummary.primary ? (
                                <div className="mt-2 space-y-0.5">
                                  {medSummary.isMultiItem ? (
                                    <>
                                      <p className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-200">
                                        <Pill className="h-3.5 w-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
                                        <span>
                                          {medSummary.primary.label} —{' '}
                                          <span className="font-semibold text-slate-600 tabular-nums dark:text-slate-300">
                                            {formatUnitsLabel(medSummary.primary.quantity)}
                                          </span>
                                        </span>
                                      </p>
                                      <button
                                        type="button"
                                        aria-expanded={isExpanded}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          toggleExpandedSale(sale.id);
                                        }}
                                        onKeyDown={(e) => e.stopPropagation()}
                                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-bold text-teal-700 transition hover:bg-teal-50 dark:text-teal-300 dark:hover:bg-teal-950/60"
                                      >
                                        <span>
                                          + {medSummary.additionalCount} more{' '}
                                          {medSummary.additionalCount === 1 ? 'item' : 'items'}
                                        </span>
                                        {isExpanded ? (
                                          <ChevronUp className="h-3.5 w-3.5" />
                                        ) : (
                                          <ChevronDown className="h-3.5 w-3.5" />
                                        )}
                                      </button>

                                      {isExpanded && (
                                        <ul
                                          onClick={(e) => e.stopPropagation()}
                                          className="mt-1.5 space-y-1 rounded-xl border border-slate-200/80 bg-slate-50/90 p-2.5 text-xs dark:border-slate-700 dark:bg-slate-800/80"
                                        >
                                          {medSummary.items.map((item) => (
                                            <li
                                              key={item.key}
                                              className="flex items-center justify-between gap-3"
                                            >
                                              <span className="font-semibold text-slate-800 dark:text-slate-200">
                                                {item.label}{' '}
                                                <span className="font-medium text-slate-500 tabular-nums dark:text-slate-400">
                                                  • {formatUnitsLabel(item.quantity)}
                                                </span>
                                              </span>
                                              <span className="shrink-0 font-bold text-slate-700 tabular-nums dark:text-slate-300">
                                                {formatGHS(item.lineTotal)}
                                              </span>
                                            </li>
                                          ))}
                                        </ul>
                                      )}
                                    </>
                                  ) : (
                                    <>
                                      <p className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-200">
                                        <Pill className="h-3.5 w-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
                                        <span>{medSummary.primary.label}</span>
                                      </p>
                                      <p className="pl-5 text-xs font-medium text-slate-500 tabular-nums dark:text-slate-400">
                                        {formatUnitsLabel(medSummary.primary.quantity)}
                                      </p>
                                    </>
                                  )}
                                </div>
                              ) : (
                                <p className="mt-2 text-xs font-medium text-slate-400 dark:text-slate-500">
                                  No item details
                                </p>
                              )}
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
                  {pagination.items.map((sale) => {
                    const methodMeta = getMethodMeta(sale.payment_method);
                    const MethodIcon = methodMeta.icon;
                    const dt = splitDateTime(sale.created_at);
                    const isVoided = sale.status === 'voided';
                    const balanceDue =
                      sale.is_credit && !isVoided
                        ? Math.max(0, sale.total_amount - sale.credit_paid)
                        : 0;
                    const medSummary = buildTransactionMedicineSummary(sale);
                    const isExpanded = expandedSaleIds.has(sale.id);

                    return (
                      <div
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
                        className={`flex w-full cursor-pointer flex-col gap-3 px-5 py-4 text-left transition hover:bg-slate-50 active:bg-slate-100 dark:hover:bg-slate-800/50 dark:active:bg-slate-800 ${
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

                        <div className="space-y-2 pl-13">
                          <div className="flex w-full flex-wrap items-center justify-between gap-2">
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

                          {/* Medicine Summary Immediately Below Payment Method */}
                          {medSummary.primary && (
                            <div className="space-y-0.5">
                              {medSummary.isMultiItem ? (
                                <>
                                  <p className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-200">
                                    <Pill className="h-3.5 w-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
                                    <span>
                                      {medSummary.primary.label} —{' '}
                                      <span className="font-semibold text-slate-600 tabular-nums dark:text-slate-300">
                                        {formatUnitsLabel(medSummary.primary.quantity)}
                                      </span>
                                    </span>
                                  </p>
                                  <button
                                    type="button"
                                    aria-expanded={isExpanded}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleExpandedSale(sale.id);
                                    }}
                                    onKeyDown={(e) => e.stopPropagation()}
                                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-bold text-teal-700 transition hover:bg-teal-50 dark:text-teal-300 dark:hover:bg-teal-950/60"
                                  >
                                    <span>
                                      + {medSummary.additionalCount} more{' '}
                                      {medSummary.additionalCount === 1 ? 'item' : 'items'}
                                    </span>
                                    {isExpanded ? (
                                      <ChevronUp className="h-3.5 w-3.5" />
                                    ) : (
                                      <ChevronDown className="h-3.5 w-3.5" />
                                    )}
                                  </button>

                                  {isExpanded && (
                                    <ul
                                      onClick={(e) => e.stopPropagation()}
                                      className="mt-1.5 space-y-1 rounded-xl border border-slate-200/80 bg-slate-50/90 p-2.5 text-xs dark:border-slate-700 dark:bg-slate-800/80"
                                    >
                                      {medSummary.items.map((item) => (
                                        <li
                                          key={item.key}
                                          className="flex items-center justify-between gap-2"
                                        >
                                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                                            {item.label}{' '}
                                            <span className="font-medium text-slate-500 tabular-nums dark:text-slate-400">
                                              • {formatUnitsLabel(item.quantity)}
                                            </span>
                                          </span>
                                          <span className="shrink-0 font-bold text-slate-700 tabular-nums dark:text-slate-300">
                                            {formatGHS(item.lineTotal)}
                                          </span>
                                        </li>
                                      ))}
                                    </ul>
                                  )}
                                </>
                              ) : (
                                <>
                                  <p className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-200">
                                    <Pill className="h-3.5 w-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
                                    <span>{medSummary.primary.label}</span>
                                  </p>
                                  <p className="pl-5 text-xs font-medium text-slate-500 tabular-nums dark:text-slate-400">
                                    {formatUnitsLabel(medSummary.primary.quantity)}
                                  </p>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Pagination Bar */}
                {pagination.totalPages > 1 && (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-3.5 dark:border-slate-800 sm:px-6">
                    <p className="text-xs font-semibold text-slate-500 tabular-nums dark:text-slate-400">
                      Showing {pagination.startIndex + 1}–{pagination.endIndex} of{' '}
                      {pagination.totalItems} transactions
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={pagination.page <= 1}
                        onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                        className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                        Previous
                      </button>
                      <span className="text-xs font-bold text-slate-700 tabular-nums dark:text-slate-300">
                        Page {pagination.page} / {pagination.totalPages}
                      </span>
                      <button
                        type="button"
                        disabled={pagination.page >= pagination.totalPages}
                        onClick={() =>
                          setCurrentPage((p) => Math.min(pagination.totalPages, p + 1))
                        }
                        className="inline-flex min-h-9 items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        Next
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </>
      )}

      {selectedSale && (
        <ReceiptModal
          sale={selectedSale}
          profile={profile}
          patients={patients}
          onClose={() => setSelectedSale(null)}
          onSaleVoided={async (updated) => {
            setSelectedSale(updated);
            setSummaryRefreshKey((k) => k + 1);
            await onRefresh();
          }}
          title="Receipt Copy"
        />
      )}
    </div>
  );
}
