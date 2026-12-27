import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Award,
  Banknote,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Package,
  ShieldAlert,
  ShoppingCart,
  TrendingUp,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useTheme } from '../context/ThemeContext';
import {
  formatGHS,
  getExpiryStatus,
  getStartOfWeek,
  isLowStock,
  isSameLocalDay,
} from '../lib/format';
import type { Medicine, PharmacyProfile, Sale } from '../types';
import type { InventoryAlertFilter } from './InventoryPage';

interface DashboardPageProps {
  profile: PharmacyProfile;
  medicines: Medicine[];
  sales: Sale[];
  onGoToPos: () => void;
  onGoToInventory: (filter: InventoryAlertFilter) => void;
}

interface DayChartPoint {
  day: string;
  dateLabel: string;
  sales: number;
  profit: number;
  orders: number;
  items: number;
  isToday: boolean;
}

function todaysRevenueLabel(amount: number): string {
  return amount > 0 ? 'No sales yesterday' : 'No sales yet today';
}

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function formatAxisGHS(value: number): string {
  if (value >= 1000) {
    const k = value / 1000;
    return `¢${Number.isInteger(k) ? k : k.toFixed(1)}k`;
  }
  return `¢${value}`;
}

export function DashboardPage({
  profile,
  medicines,
  sales,
  onGoToPos,
  onGoToInventory,
}: DashboardPageProps) {
  const { isDark } = useTheme();
  const [showDailyBreakdown, setShowDailyBreakdown] = useState(false);

  const stats = useMemo(() => {
    const now = new Date();
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);

    const activeSales = sales.filter((s) => s.status !== 'voided');
    const todaySales = activeSales.filter((s) => isSameLocalDay(s.created_at, now));
    const yesterdaySales = activeSales.filter((s) =>
      isSameLocalDay(s.created_at, yesterday)
    );

    const todaysRevenue = todaySales.reduce((sum, s) => sum + s.total_amount, 0);
    const todaysProfit = todaySales.reduce((sum, s) => sum + s.total_profit, 0);
    const itemsSoldToday = todaySales.reduce((sum, s) => sum + s.items_count, 0);
    const todayOrders = todaySales.length;
    const avgBasket = todayOrders > 0 ? todaysRevenue / todayOrders : 0;
    const profitMargin =
      todaysRevenue > 0 ? Math.round((todaysProfit / todaysRevenue) * 100) : 0;

    const yesterdayRevenue = yesterdaySales.reduce((sum, s) => sum + s.total_amount, 0);
    const salesChangePct =
      todaysRevenue > 0 && yesterdayRevenue > 0
        ? Math.round(((todaysRevenue - yesterdayRevenue) / yesterdayRevenue) * 100)
        : null;

    // Alert groups
    const lowStockMeds = medicines.filter((m) => isLowStock(m.stock_quantity));
    const expiringSoonMeds = medicines.filter(
      (m) => getExpiryStatus(m.expiry_date) === 'expiring'
    );
    const expiredMeds = medicines.filter(
      (m) => getExpiryStatus(m.expiry_date) === 'expired'
    );

    const totalAttentionItems = new Set([
      ...lowStockMeds.map((m) => m.id),
      ...expiringSoonMeds.map((m) => m.id),
      ...expiredMeds.map((m) => m.id),
    ]).size;

    // Top 5 selling medicines this week
    const weekStart = getStartOfWeek(now);
    const medTotals = new Map<
      string,
      { name: string; quantity: number; revenue: number }
    >();
    for (const sale of activeSales) {
      if (new Date(sale.created_at) < weekStart) continue;
      for (const item of sale.items) {
        const key = item.medicine_name.toLowerCase();
        const prev = medTotals.get(key) ?? {
          name: item.medicine_name,
          quantity: 0,
          revenue: 0,
        };
        prev.quantity += item.quantity;
        prev.revenue += item.line_total;
        medTotals.set(key, prev);
      }
    }
    const topFive = Array.from(medTotals.values())
      .sort((a, b) => b.quantity - a.quantity || b.revenue - a.revenue)
      .slice(0, 5);
    const topQtyMax = topFive[0]?.quantity ?? 1;
    const topFiveUnitsTotal = topFive.reduce((sum, item) => sum + item.quantity, 0);

    // Last 7 days bar chart data
    const chartData: DayChartPoint[] = [];
    for (let i = 6; i >= 0; i--) {
      const ref = new Date(now);
      ref.setHours(0, 0, 0, 0);
      ref.setDate(ref.getDate() - i);
      const dayList = activeSales.filter((s) => isSameLocalDay(s.created_at, ref));
      const dayRevenue = dayList.reduce((sum, s) => sum + s.total_amount, 0);
      const dayProfit = dayList.reduce((sum, s) => sum + s.total_profit, 0);
      const dayItems = dayList.reduce((sum, s) => sum + s.items_count, 0);
      chartData.push({
        day:
          i === 0
            ? 'Today'
            : ref.toLocaleDateString('en-GB', { weekday: 'short' }),
        dateLabel: ref.toLocaleDateString('en-GB', {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
        }),
        sales: Number(dayRevenue.toFixed(2)),
        profit: Number(dayProfit.toFixed(2)),
        orders: dayList.length,
        items: dayItems,
        isToday: i === 0,
      });
    }

    const weekSalesTotal = chartData.reduce((sum, d) => sum + d.sales, 0);
    const weekProfitTotal = chartData.reduce((sum, d) => sum + d.profit, 0);
    const weekOrdersTotal = chartData.reduce((sum, d) => sum + d.orders, 0);
    const weekItemsTotal = chartData.reduce((sum, d) => sum + d.items, 0);
    const dailyAverage = weekSalesTotal / 7;
    const bestDay = chartData.reduce<DayChartPoint | null>(
      (best, cur) => (cur.sales > (best?.sales ?? 0) ? cur : best),
      null
    );

    return {
      todaysRevenue,
      todaysProfit,
      itemsSoldToday,
      todayOrders,
      avgBasket,
      profitMargin,
      salesChangePct,
      lowStockMeds,
      expiringSoonMeds,
      expiredMeds,
      totalAttentionItems,
      topFive,
      topQtyMax,
      topFiveUnitsTotal,
      chartData,
      weekSalesTotal,
      weekProfitTotal,
      weekOrdersTotal,
      weekItemsTotal,
      dailyAverage,
      bestDay,
    };
  }, [medicines, sales]);

  const todayFormatted = new Date().toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  const displayName = profile.pharmacist_name.trim() || profile.pharmacy_name;

  const formatPreviewNames = (items: Medicine[]) => {
    if (items.length === 0) return '';
    const first = items.slice(0, 2).map((m) => m.name);
    const extra = items.length - first.length;
    return extra > 0 ? `${first.join(', ')} +${extra} more` : first.join(', ');
  };

  return (
    <div className="space-y-6">
      {/* Hero Header Banner */}
      <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-teal-800 via-teal-700 to-sky-700 p-5 text-white shadow-lg shadow-teal-900/15 dark:from-teal-900 dark:via-teal-800 dark:to-sky-900 sm:p-7">
        <div className="pointer-events-none absolute -right-12 -top-12 h-48 w-48 rounded-full bg-white/10 blur-2xl" />
        <div className="pointer-events-none absolute -bottom-16 left-1/3 h-40 w-40 rounded-full bg-sky-300/15 blur-2xl" />

        <div className="relative flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-white/15 px-3 py-1 text-xs font-semibold text-teal-50 backdrop-blur-xs">
                {todayFormatted}
              </span>
              {stats.totalAttentionItems === 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-400/25 px-3 py-1 text-xs font-bold text-emerald-50 ring-1 ring-emerald-200/30">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  All stock healthy
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    onGoToInventory(
                      stats.expiredMeds.length > 0
                        ? 'expired'
                        : stats.expiringSoonMeds.length > 0
                          ? 'expiring'
                          : 'low-stock'
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/25 px-3 py-1 text-xs font-bold text-amber-50 ring-1 ring-amber-200/40 transition hover:bg-amber-400/35"
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {stats.totalAttentionItems}{' '}
                  {stats.totalAttentionItems === 1 ? 'item needs' : 'items need'} attention
                </button>
              )}
            </div>

            <div>
              <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
                {getGreeting()}, {displayName}
              </h1>
              <p className="mt-0.5 text-sm font-medium text-teal-100">
                {profile.pharmacy_name}
                {profile.location ? ` • ${profile.location}` : ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onGoToPos}
            className="flex min-h-14 w-full shrink-0 items-center justify-center gap-2.5 rounded-2xl bg-white px-7 py-3.5 text-base font-extrabold text-teal-800 shadow-lg shadow-teal-950/20 ring-2 ring-white/40 transition hover:bg-teal-50 active:scale-[0.98] sm:w-auto"
          >
            <ShoppingCart className="h-5 w-5" />
            New Sale
          </button>
        </div>
      </section>

      {/* Today's KPI Cards */}
      <section aria-label="Today's summary" className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {/* Today's Sales */}
        <div className="group relative overflow-hidden rounded-3xl border border-slate-200/90 bg-gradient-to-br from-white via-white to-teal-50/60 p-5 shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:border-teal-300 hover:shadow-md dark:border-slate-700/70 dark:from-slate-900 dark:via-slate-900 dark:to-teal-950/35 dark:hover:border-teal-600/80">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-teal-500 to-emerald-400" />
          <div className="pointer-events-none absolute -right-8 -top-8 h-24 w-24 rounded-full bg-teal-400/10 blur-2xl dark:bg-teal-400/10" />
          <div className="relative flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-500 dark:text-slate-400">
                Today&apos;s Sales
              </p>
              <p className="mt-2.5 text-3xl font-extrabold tracking-tight text-slate-950 tabular-nums dark:text-white xl:text-[2.1rem]">
                {formatGHS(stats.todaysRevenue)}
              </p>
            </div>
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-teal-500/15 text-teal-700 ring-1 ring-teal-500/20 dark:bg-teal-500/15 dark:text-teal-300 dark:ring-teal-400/25">
              <Banknote className="h-6 w-6" />
            </div>
          </div>
          <div className="relative mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-slate-100/70 px-3 py-2 dark:bg-slate-800/60">
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              {stats.todayOrders} {stats.todayOrders === 1 ? 'receipt' : 'receipts'} today
            </span>
            {stats.salesChangePct !== null ? (
              <span
                className={`inline-flex items-center gap-0.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                  stats.salesChangePct >= 0
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'bg-red-500/15 text-red-700 dark:text-red-300'
                }`}
              >
                {stats.salesChangePct >= 0 ? (
                  <ArrowUpRight className="h-3.5 w-3.5" />
                ) : (
                  <ArrowDownRight className="h-3.5 w-3.5" />
                )}
                {Math.abs(stats.salesChangePct)}% vs yesterday
              </span>
            ) : (
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {todaysRevenueLabel(stats.todaysRevenue)}
              </span>
            )}
          </div>
        </div>

        {/* Today's Profit */}
        <div className="group relative overflow-hidden rounded-3xl border border-slate-200/90 bg-gradient-to-br from-white via-white to-sky-50/60 p-5 shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:border-sky-300 hover:shadow-md dark:border-slate-700/70 dark:from-slate-900 dark:via-slate-900 dark:to-sky-950/35 dark:hover:border-sky-600/80">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-sky-500 to-cyan-400" />
          <div className="pointer-events-none absolute -right-8 -top-8 h-24 w-24 rounded-full bg-sky-400/10 blur-2xl dark:bg-sky-400/10" />
          <div className="relative flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-500 dark:text-slate-400">
                Today&apos;s Profit
              </p>
              <p className="mt-2.5 text-3xl font-extrabold tracking-tight text-slate-950 tabular-nums dark:text-white xl:text-[2.1rem]">
                {formatGHS(stats.todaysProfit)}
              </p>
            </div>
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-700 ring-1 ring-sky-500/20 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-400/25">
              <TrendingUp className="h-6 w-6" />
            </div>
          </div>
          <div className="relative mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-slate-100/70 px-3 py-2 dark:bg-slate-800/60">
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              Estimated earnings
            </span>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                stats.todaysRevenue > 0
                  ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                  : 'bg-slate-200/80 text-slate-500 dark:bg-slate-700/70 dark:text-slate-400'
              }`}
            >
              {stats.todaysRevenue > 0 ? `${stats.profitMargin}% margin` : '—'}
            </span>
          </div>
        </div>

        {/* Items Sold Today */}
        <div className="group relative overflow-hidden rounded-3xl border border-slate-200/90 bg-gradient-to-br from-white via-white to-emerald-50/60 p-5 shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:border-emerald-300 hover:shadow-md dark:border-slate-700/70 dark:from-slate-900 dark:via-slate-900 dark:to-emerald-950/30 dark:hover:border-emerald-600/80">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-emerald-500 to-teal-400" />
          <div className="pointer-events-none absolute -right-8 -top-8 h-24 w-24 rounded-full bg-emerald-400/10 blur-2xl dark:bg-emerald-400/10" />
          <div className="relative flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-500 dark:text-slate-400">
                Items Sold
              </p>
              <p className="mt-2.5 text-3xl font-extrabold tracking-tight text-slate-950 tabular-nums dark:text-white xl:text-[2.1rem]">
                {stats.itemsSoldToday}
              </p>
            </div>
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-700 ring-1 ring-emerald-500/20 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-400/25">
              <Package className="h-6 w-6" />
            </div>
          </div>
          <div className="relative mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-slate-100/70 px-3 py-2 dark:bg-slate-800/60">
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              Avg. per sale
            </span>
            <span className="rounded-full bg-slate-200/80 px-2.5 py-0.5 text-[11px] font-bold text-slate-700 tabular-nums dark:bg-slate-700/70 dark:text-slate-200">
              {stats.todayOrders > 0 ? formatGHS(stats.avgBasket) : '—'}
            </span>
          </div>
        </div>
      </section>

      {/* Stock & Expiry Alerts */}
      <section aria-label="Stock and expiry alerts" className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {/* Low Stock Alert */}
        <button
          type="button"
          onClick={() => onGoToInventory('low-stock')}
          className={`group relative flex min-h-34 flex-col justify-between overflow-hidden rounded-3xl border p-5 text-left shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:shadow-md active:scale-[0.99] ${
            stats.lowStockMeds.length > 0
              ? 'border-red-200/90 bg-gradient-to-br from-red-50/90 via-white to-white hover:border-red-400 dark:border-red-500/35 dark:from-red-950/55 dark:via-slate-900 dark:to-slate-900 dark:hover:border-red-400/70'
              : 'border-emerald-200/90 bg-gradient-to-br from-emerald-50/70 via-white to-white hover:border-emerald-400 dark:border-emerald-500/30 dark:from-emerald-950/40 dark:via-slate-900 dark:to-slate-900'
          }`}
        >
          <div
            className={`absolute inset-x-0 top-0 h-1 ${
              stats.lowStockMeds.length > 0 ? 'bg-red-500' : 'bg-emerald-500'
            }`}
          />
          <div className="flex w-full items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p
                  className={`text-xs font-extrabold uppercase tracking-wide ${
                    stats.lowStockMeds.length > 0
                      ? 'text-red-700 dark:text-red-300'
                      : 'text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  Low Stock (&lt;5)
                </p>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    stats.lowStockMeds.length > 0
                      ? 'bg-red-500/15 text-red-700 dark:text-red-300'
                      : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {stats.lowStockMeds.length > 0 ? 'Reorder' : 'Healthy'}
                </span>
              </div>
              <p
                className={`mt-2 text-4xl font-extrabold tracking-tight tabular-nums ${
                  stats.lowStockMeds.length > 0
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {stats.lowStockMeds.length}
              </p>
            </div>
            <div
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl shadow-sm ${
                stats.lowStockMeds.length > 0
                  ? 'bg-red-500/15 text-red-600 ring-1 ring-red-500/25 dark:text-red-400'
                  : 'bg-emerald-500/15 text-emerald-600 ring-1 ring-emerald-500/25 dark:text-emerald-400'
              }`}
            >
              {stats.lowStockMeds.length > 0 ? (
                <AlertTriangle className="h-6 w-6" />
              ) : (
                <CheckCircle2 className="h-6 w-6" />
              )}
            </div>
          </div>
          <div className="mt-4 flex w-full items-center justify-between gap-2 border-t border-slate-200/70 pt-3 text-xs font-semibold dark:border-slate-800">
            <span className="truncate text-slate-600 dark:text-slate-300">
              {stats.lowStockMeds.length > 0
                ? formatPreviewNames(stats.lowStockMeds)
                : 'Everything well stocked'}
            </span>
            <span
              className={`inline-flex shrink-0 items-center gap-1 font-bold ${
                stats.lowStockMeds.length > 0
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-emerald-700 dark:text-emerald-400'
              }`}
            >
              View
              <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
            </span>
          </div>
        </button>

        {/* Expiring Soon (30 days) */}
        <button
          type="button"
          onClick={() => onGoToInventory('expiring')}
          className={`group relative flex min-h-34 flex-col justify-between overflow-hidden rounded-3xl border p-5 text-left shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:shadow-md active:scale-[0.99] ${
            stats.expiringSoonMeds.length > 0
              ? 'border-orange-200/90 bg-gradient-to-br from-orange-50/90 via-white to-white hover:border-orange-400 dark:border-orange-500/35 dark:from-orange-950/50 dark:via-slate-900 dark:to-slate-900 dark:hover:border-orange-400/70'
              : 'border-emerald-200/90 bg-gradient-to-br from-emerald-50/70 via-white to-white hover:border-emerald-400 dark:border-emerald-500/30 dark:from-emerald-950/40 dark:via-slate-900 dark:to-slate-900'
          }`}
        >
          <div
            className={`absolute inset-x-0 top-0 h-1 ${
              stats.expiringSoonMeds.length > 0 ? 'bg-orange-500' : 'bg-emerald-500'
            }`}
          />
          <div className="flex w-full items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p
                  className={`text-xs font-extrabold uppercase tracking-wide ${
                    stats.expiringSoonMeds.length > 0
                      ? 'text-orange-800 dark:text-orange-300'
                      : 'text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  Expiring (30d)
                </p>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    stats.expiringSoonMeds.length > 0
                      ? 'bg-orange-500/15 text-orange-700 dark:text-orange-300'
                      : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {stats.expiringSoonMeds.length > 0 ? 'Sell soon' : 'Fresh'}
                </span>
              </div>
              <p
                className={`mt-2 text-4xl font-extrabold tracking-tight tabular-nums ${
                  stats.expiringSoonMeds.length > 0
                    ? 'text-orange-600 dark:text-orange-400'
                    : 'text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {stats.expiringSoonMeds.length}
              </p>
            </div>
            <div
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl shadow-sm ${
                stats.expiringSoonMeds.length > 0
                  ? 'bg-orange-500/15 text-orange-600 ring-1 ring-orange-500/25 dark:text-orange-400'
                  : 'bg-emerald-500/15 text-emerald-600 ring-1 ring-emerald-500/25 dark:text-emerald-400'
              }`}
            >
              {stats.expiringSoonMeds.length > 0 ? (
                <Clock className="h-6 w-6" />
              ) : (
                <CheckCircle2 className="h-6 w-6" />
              )}
            </div>
          </div>
          <div className="mt-4 flex w-full items-center justify-between gap-2 border-t border-slate-200/70 pt-3 text-xs font-semibold dark:border-slate-800">
            <span className="truncate text-slate-600 dark:text-slate-300">
              {stats.expiringSoonMeds.length > 0
                ? formatPreviewNames(stats.expiringSoonMeds)
                : 'None expiring in 30 days'}
            </span>
            <span
              className={`inline-flex shrink-0 items-center gap-1 font-bold ${
                stats.expiringSoonMeds.length > 0
                  ? 'text-orange-600 dark:text-orange-400'
                  : 'text-emerald-700 dark:text-emerald-400'
              }`}
            >
              View
              <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
            </span>
          </div>
        </button>

        {/* Expired Medicines */}
        <button
          type="button"
          onClick={() => onGoToInventory('expired')}
          className={`group relative flex min-h-34 flex-col justify-between overflow-hidden rounded-3xl border p-5 text-left shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:shadow-md active:scale-[0.99] ${
            stats.expiredMeds.length > 0
              ? 'border-rose-300 bg-gradient-to-br from-rose-50 via-white to-white hover:border-rose-500 dark:border-rose-500/45 dark:from-rose-950/65 dark:via-slate-900 dark:to-slate-900 dark:hover:border-rose-400/80'
              : 'border-emerald-200/90 bg-gradient-to-br from-emerald-50/70 via-white to-white hover:border-emerald-400 dark:border-emerald-500/30 dark:from-emerald-950/40 dark:via-slate-900 dark:to-slate-900'
          }`}
        >
          <div
            className={`absolute inset-x-0 top-0 h-1 ${
              stats.expiredMeds.length > 0 ? 'bg-rose-600' : 'bg-emerald-500'
            }`}
          />
          <div className="flex w-full items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p
                  className={`text-xs font-extrabold uppercase tracking-wide ${
                    stats.expiredMeds.length > 0
                      ? 'text-rose-700 dark:text-rose-300'
                      : 'text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  Expired
                </p>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    stats.expiredMeds.length > 0
                      ? 'bg-rose-600 text-white'
                      : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {stats.expiredMeds.length > 0 ? 'Blocked' : 'Clear'}
                </span>
              </div>
              <p
                className={`mt-2 text-4xl font-extrabold tracking-tight tabular-nums ${
                  stats.expiredMeds.length > 0
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {stats.expiredMeds.length}
              </p>
            </div>
            <div
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl shadow-sm ${
                stats.expiredMeds.length > 0
                  ? 'bg-rose-600 text-white shadow-rose-600/30'
                  : 'bg-emerald-500/15 text-emerald-600 ring-1 ring-emerald-500/25 dark:text-emerald-400'
              }`}
            >
              {stats.expiredMeds.length > 0 ? (
                <ShieldAlert className="h-6 w-6" />
              ) : (
                <CheckCircle2 className="h-6 w-6" />
              )}
            </div>
          </div>
          <div className="mt-4 flex w-full items-center justify-between gap-2 border-t border-slate-200/70 pt-3 text-xs font-semibold dark:border-slate-800">
            <span className="truncate text-slate-600 dark:text-slate-300">
              {stats.expiredMeds.length > 0
                ? formatPreviewNames(stats.expiredMeds)
                : 'No expired stock on shelf'}
            </span>
            <span
              className={`inline-flex shrink-0 items-center gap-1 font-bold ${
                stats.expiredMeds.length > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-emerald-700 dark:text-emerald-400'
              }`}
            >
              View
              <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
            </span>
          </div>
        </button>
      </section>

      {/* Bar Chart & Top 5 Selling Medicines */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
        {/* Last 7 Days Sales Bar Chart */}
        <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-6 lg:col-span-3">
          <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h2 className="text-lg font-extrabold text-slate-900 dark:text-slate-100">
                Last 7 Days Sales
              </h2>
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Daily sales in Ghana Cedis (GH¢) • Today highlighted
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <div className="rounded-2xl bg-teal-50 px-3.5 py-2 ring-1 ring-teal-100 dark:bg-teal-950/60 dark:ring-teal-800/70">
                <p className="text-[10px] font-bold uppercase tracking-wide text-teal-700 dark:text-teal-300">
                  7-Day Total
                </p>
                <p className="text-sm font-extrabold text-teal-900 tabular-nums dark:text-teal-200">
                  {formatGHS(stats.weekSalesTotal)}
                </p>
              </div>
              <div className="rounded-2xl bg-slate-50 px-3.5 py-2 ring-1 ring-slate-200 dark:bg-slate-800 dark:ring-slate-700">
                <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Daily Avg
                </p>
                <p className="text-sm font-extrabold text-slate-800 tabular-nums dark:text-slate-100">
                  {formatGHS(stats.dailyAverage)}
                </p>
              </div>
            </div>
          </div>

          {stats.weekSalesTotal === 0 ? (
            <div className="flex h-72 flex-col items-center justify-center rounded-2xl bg-slate-50 px-4 text-center dark:bg-slate-800/60">
              <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-teal-50 text-teal-600 dark:bg-teal-950/70 dark:text-teal-300">
                <Banknote className="h-7 w-7" />
              </div>
              <p className="text-base font-bold text-slate-700 dark:text-slate-200">
                No sales in the last 7 days yet
              </p>
              <p className="mt-1 max-w-xs text-xs text-slate-500 dark:text-slate-400">
                Your daily sales bars will appear here as soon as you make a sale.
              </p>
              <button
                type="button"
                onClick={onGoToPos}
                className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-xl bg-teal-700 px-4 text-sm font-bold text-white transition hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500"
              >
                <ShoppingCart className="h-4 w-4" />
                Make First Sale
              </button>
            </div>
          ) : (
            <>
              <div className="h-72 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={stats.chartData}
                    margin={{ top: 12, right: 10, left: 0, bottom: 2 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke={isDark ? '#1e293b' : '#e2e8f0'}
                    />
                    <XAxis
                      dataKey="day"
                      axisLine={false}
                      tickLine={false}
                      tick={{
                        fill: isDark ? '#cbd5e1' : '#334155',
                        fontSize: 12,
                        fontWeight: 700,
                      }}
                    />
                    <YAxis
                      axisLine={false}
                      tickLine={false}
                      width={52}
                      tick={{
                        fill: isDark ? '#94a3b8' : '#64748b',
                        fontSize: 12,
                        fontWeight: 500,
                      }}
                      tickFormatter={formatAxisGHS}
                    />
                    {stats.dailyAverage > 0 && (
                      <ReferenceLine
                        y={stats.dailyAverage}
                        stroke={isDark ? '#38bdf8' : '#0284c7'}
                        strokeDasharray="4 4"
                        strokeOpacity={0.7}
                      />
                    )}
                    <Tooltip
                      cursor={{ fill: isDark ? 'rgba(20, 184, 166, 0.12)' : '#f0fdfa' }}
                      content={({ active, payload }) => {
                        if (!active || !payload?.length) return null;
                        const point = payload[0].payload as DayChartPoint;
                        return (
                          <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-xl dark:border-slate-700 dark:bg-slate-800">
                            <p className="text-xs font-bold text-slate-500 dark:text-slate-400">
                              {point.dateLabel}
                              {point.isToday ? ' (Today)' : ''}
                            </p>
                            <p className="mt-1 text-base font-extrabold text-teal-800 tabular-nums dark:text-teal-300">
                              {formatGHS(point.sales)}
                            </p>
                            <div className="mt-1 space-y-0.5 border-t border-slate-100 pt-1 text-xs font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-300">
                              <p>Profit: {formatGHS(point.profit)}</p>
                              <p>
                                {point.orders}{' '}
                                {point.orders === 1 ? 'sale' : 'sales'}
                              </p>
                            </div>
                          </div>
                        );
                      }}
                    />
                    <Bar dataKey="sales" radius={[10, 10, 4, 4]} maxBarSize={52}>
                      {stats.chartData.map((entry) => (
                        <Cell
                          key={entry.dateLabel}
                          fill={
                            entry.isToday
                              ? isDark
                                ? '#2dd4bf'
                                : '#0f766e'
                              : isDark
                                ? '#115e59'
                                : '#5eead4'
                          }
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs font-semibold text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <div className="flex flex-wrap items-center gap-4">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm bg-teal-700 dark:bg-teal-400" />
                    Today
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm bg-teal-300 dark:bg-teal-800" />
                    Past days
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-0.5 w-4 border-t-2 border-dashed border-sky-600 dark:border-sky-400" />
                    Average
                  </span>
                </div>
                {stats.bestDay && stats.bestDay.sales > 0 && (
                  <span className="text-slate-600 dark:text-slate-300">
                    Best day:{' '}
                    <span className="font-extrabold text-teal-800 dark:text-teal-300">
                      {stats.bestDay.day} ({formatGHS(stats.bestDay.sales)})
                    </span>
                  </span>
                )}
              </div>

              {/* Expandable Daily Figures */}
              <div className="mt-3 border-t border-slate-100 pt-3 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowDailyBreakdown((prev) => !prev)}
                  aria-expanded={showDailyBreakdown}
                  aria-controls="daily-sales-breakdown"
                  className="flex min-h-11 w-full items-center justify-between rounded-2xl bg-slate-50 px-4 py-2.5 text-xs font-bold text-slate-700 transition hover:bg-teal-50 hover:text-teal-800 dark:bg-slate-800/70 dark:text-slate-200 dark:hover:bg-teal-950/60 dark:hover:text-teal-300"
                >
                  <span>
                    {showDailyBreakdown ? 'Hide daily figures' : 'Show daily figures'}
                  </span>
                  {showDailyBreakdown ? (
                    <ChevronUp className="h-4 w-4 shrink-0" />
                  ) : (
                    <ChevronDown className="h-4 w-4 shrink-0" />
                  )}
                </button>

                {showDailyBreakdown && (
                  <div
                    id="daily-sales-breakdown"
                    className="mt-3 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800"
                  >
                    <div className="hidden grid-cols-12 bg-slate-50 px-4 py-2 text-[11px] font-bold uppercase tracking-wide text-slate-500 dark:bg-slate-800/80 dark:text-slate-400 sm:grid">
                      <span className="col-span-4">Day</span>
                      <span className="col-span-2 text-right">Receipts</span>
                      <span className="col-span-2 text-right">Items</span>
                      <span className="col-span-2 text-right">Profit</span>
                      <span className="col-span-2 text-right">Sales</span>
                    </div>
                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {[...stats.chartData].reverse().map((row) => {
                        const isBest =
                          stats.bestDay?.dateLabel === row.dateLabel && row.sales > 0;
                        return (
                          <div
                            key={row.dateLabel}
                            className={`px-4 py-3 text-xs transition ${
                              row.isToday
                                ? 'bg-teal-50/60 dark:bg-teal-950/35'
                                : 'bg-white dark:bg-slate-900'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 sm:hidden">
                              <div className="min-w-0">
                                <p className="flex flex-wrap items-center gap-1.5 font-extrabold text-slate-900 dark:text-slate-100">
                                  <span>{row.dateLabel}</span>
                                  {row.isToday && (
                                    <span className="rounded-full bg-teal-700 px-2 py-0.5 text-[10px] font-bold text-white dark:bg-teal-500 dark:text-slate-950">
                                      Today
                                    </span>
                                  )}
                                  {isBest && !row.isToday && (
                                    <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-800 dark:bg-sky-950/80 dark:text-sky-300">
                                      Best
                                    </span>
                                  )}
                                </p>
                                <p className="mt-0.5 font-medium text-slate-500 dark:text-slate-400">
                                  {row.orders} {row.orders === 1 ? 'receipt' : 'receipts'} •{' '}
                                  {row.items} {row.items === 1 ? 'item' : 'items'} • Profit{' '}
                                  <span className="font-semibold text-sky-700 dark:text-sky-300">
                                    {formatGHS(row.profit)}
                                  </span>
                                </p>
                              </div>
                              <p className="shrink-0 text-sm font-extrabold text-teal-800 tabular-nums dark:text-teal-300">
                                {formatGHS(row.sales)}
                              </p>
                            </div>
                            <div className="hidden grid-cols-12 items-center gap-2 sm:grid">
                              <div className="col-span-4 flex flex-wrap items-center gap-1.5">
                                <span className="font-bold text-slate-900 dark:text-slate-100">
                                  {row.dateLabel}
                                </span>
                                {row.isToday && (
                                  <span className="rounded-full bg-teal-700 px-2 py-0.5 text-[10px] font-bold text-white dark:bg-teal-500 dark:text-slate-950">
                                    Today
                                  </span>
                                )}
                                {isBest && !row.isToday && (
                                  <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-bold text-sky-800 dark:bg-sky-950/80 dark:text-sky-300">
                                    Best
                                  </span>
                                )}
                              </div>
                              <span className="col-span-2 text-right font-semibold text-slate-600 tabular-nums dark:text-slate-300">
                                {row.orders}
                              </span>
                              <span className="col-span-2 text-right font-semibold text-slate-600 tabular-nums dark:text-slate-300">
                                {row.items}
                              </span>
                              <span className="col-span-2 text-right font-semibold text-sky-700 tabular-nums dark:text-sky-300">
                                {formatGHS(row.profit)}
                              </span>
                              <span className="col-span-2 text-right font-extrabold text-teal-800 tabular-nums dark:text-teal-300">
                                {formatGHS(row.sales)}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-extrabold dark:border-slate-700 dark:bg-slate-800/80">
                      <span className="text-slate-700 dark:text-slate-200">
                        7-Day Total ({stats.weekOrdersTotal}{' '}
                        {stats.weekOrdersTotal === 1 ? 'receipt' : 'receipts'},{' '}
                        {stats.weekItemsTotal}{' '}
                        {stats.weekItemsTotal === 1 ? 'item' : 'items'})
                      </span>
                      <div className="flex items-center gap-4 tabular-nums">
                        <span className="text-sky-700 dark:text-sky-300">
                          Profit {formatGHS(stats.weekProfitTotal)}
                        </span>
                        <span className="text-teal-800 dark:text-teal-300">
                          {formatGHS(stats.weekSalesTotal)}
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </section>

        {/* Top 5 Selling Medicines This Week */}
        <section className="flex flex-col rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-6 lg:col-span-2">
          <div className="mb-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-sky-50 text-sky-700 ring-1 ring-sky-100 dark:bg-sky-950/70 dark:text-sky-300 dark:ring-sky-800/70">
                <Award className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-lg font-extrabold text-slate-900 dark:text-slate-100">
                  Top 5 Medicines
                </h2>
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Best sellers this week
                </p>
              </div>
            </div>
            {stats.topFiveUnitsTotal > 0 && (
              <span className="rounded-full bg-teal-50 px-2.5 py-1 text-xs font-bold text-teal-800 dark:bg-teal-950/70 dark:text-teal-300">
                {stats.topFiveUnitsTotal} sold
              </span>
            )}
          </div>

          {stats.topFive.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-2xl bg-slate-50 px-4 py-12 text-center dark:bg-slate-800/60">
              <Package className="mb-2.5 h-9 w-9 text-slate-300 dark:text-slate-600" />
              <p className="text-sm font-bold text-slate-600 dark:text-slate-300">
                No sales this week yet
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Your top medicines will rank here automatically.
              </p>
            </div>
          ) : (
            <div className="flex-1 space-y-3">
              {stats.topFive.map((item, idx) => {
                const widthPct = Math.max(
                  8,
                  Math.round((item.quantity / stats.topQtyMax) * 100)
                );
                return (
                  <div
                    key={item.name}
                    className="rounded-2xl border border-slate-100 bg-slate-50/80 p-3.5 transition hover:border-teal-200 hover:bg-teal-50/30 dark:border-slate-800 dark:bg-slate-800/60 dark:hover:border-teal-700/70 dark:hover:bg-slate-800"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <span
                          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-xs font-extrabold tracking-tight tabular-nums ${
                            idx === 0
                              ? 'bg-teal-700 text-white shadow-xs dark:bg-teal-500 dark:text-slate-950'
                              : idx === 1
                                ? 'bg-sky-600 text-white shadow-xs dark:bg-sky-500 dark:text-slate-950'
                                : idx === 2
                                  ? 'bg-teal-100 text-teal-900 dark:bg-teal-950 dark:text-teal-300'
                                  : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200'
                          }`}
                        >
                          #{idx + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-extrabold text-slate-900 dark:text-slate-100">
                            {item.name}
                          </p>
                          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                            {item.quantity} {item.quantity === 1 ? 'unit' : 'units'} sold
                          </p>
                        </div>
                      </div>
                      <p className="shrink-0 text-sm font-extrabold text-teal-800 tabular-nums dark:text-teal-300">
                        {formatGHS(item.revenue)}
                      </p>
                    </div>
                    <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200/80 dark:bg-slate-700">
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${
                          idx === 0
                            ? 'bg-teal-700 dark:bg-teal-400'
                            : idx === 1
                              ? 'bg-sky-600 dark:bg-sky-400'
                              : 'bg-teal-400 dark:bg-teal-600'
                        }`}
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
