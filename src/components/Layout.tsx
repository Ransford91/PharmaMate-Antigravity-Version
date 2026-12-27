import { useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  ShoppingCart,
  Pill,
  History,
  Truck,
  Users,
  Settings,
  LogOut,
  Menu,
  X,
  Cross,
} from 'lucide-react';
import type { PharmacyProfile } from '../types';
import { isSupabaseConfigured } from '../lib/supabase';
import { ThemeToggle } from './ThemeToggle';

interface LayoutProps {
  profile: PharmacyProfile;
  onSignOut: () => void;
  alertCount: number;
  children: ReactNode;
}

interface NavItem {
  to: string;
  label: string;
  shortLabel: string;
  icon: typeof LayoutDashboard;
}

const NAV_ITEMS: NavItem[] = [
  { to: '/pos', label: 'Sell / POS', shortLabel: 'Sell', icon: ShoppingCart },
  { to: '/dashboard', label: 'Dashboard', shortLabel: 'Home', icon: LayoutDashboard },
  { to: '/medicines', label: 'Medicines', shortLabel: 'Stock', icon: Pill },
  { to: '/sales', label: 'Sales History', shortLabel: 'History', icon: History },
  { to: '/suppliers', label: 'Suppliers', shortLabel: 'Suppliers', icon: Truck },
  { to: '/patients', label: 'Customers', shortLabel: 'Patients', icon: Users },
  { to: '/settings', label: 'Settings', shortLabel: 'Settings', icon: Settings },
];

const MOBILE_PRIMARY_PATHS = ['/pos', '/dashboard', '/medicines', '/sales'];

export function Layout({
  profile,
  onSignOut,
  alertCount,
  children,
}: LayoutProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();

  const secondaryItems = NAV_ITEMS.filter(
    (item) => !MOBILE_PRIMARY_PATHS.includes(item.to)
  );
  const isSecondaryActive = secondaryItems.some(
    (item) => location.pathname === item.to
  );

  return (
    <div className="min-h-screen bg-[#f4f8f9] transition-colors dark:bg-[#0b1220] lg:flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:fixed lg:inset-y-0 lg:left-0 lg:flex lg:w-68 lg:flex-col lg:border-r lg:border-slate-200 lg:bg-white dark:lg:border-slate-800 dark:lg:bg-slate-900">
        {/* Brand */}
        <div className="flex items-center gap-3 border-b border-slate-100 bg-gradient-to-r from-teal-700 to-sky-700 px-5 py-5 text-white dark:border-slate-800 dark:from-teal-800 dark:to-sky-900">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-white text-teal-700 shadow-sm">
            <Cross className="h-6 w-6 fill-teal-700" />
          </div>
          <div className="min-w-0">
            <p className="text-lg font-extrabold leading-tight tracking-tight">
              PharmaMate POS
            </p>
            <p className="truncate text-xs text-teal-100">
              {profile.pharmacy_name}
            </p>
          </div>
        </div>

        {/* Nav Links */}
        <nav className="flex-1 space-y-1.5 overflow-y-auto p-3.5" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isPos = item.to === '/pos';
            return (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `flex min-h-13 w-full items-center justify-between rounded-2xl px-4 py-3 text-left text-base font-bold transition ${
                    isActive
                      ? isPos
                        ? 'bg-teal-700 text-white shadow-md shadow-teal-700/20 dark:bg-teal-600'
                        : 'bg-teal-50 text-teal-800 ring-1 ring-teal-200 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/80'
                      : isPos
                        ? 'bg-sky-50 text-sky-800 hover:bg-sky-100 dark:bg-sky-950/50 dark:text-sky-300 dark:hover:bg-sky-900/60'
                        : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/80'
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <span className="flex items-center gap-3">
                      <Icon className="h-5 w-5 shrink-0" />
                      {item.label}
                    </span>
                    {item.to === '/medicines' && alertCount > 0 && (
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-extrabold ${
                          isActive
                            ? 'bg-red-600 text-white'
                            : 'bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300'
                        }`}
                      >
                        {alertCount}
                      </span>
                    )}
                  </>
                )}
              </NavLink>
            );
          })}
        </nav>

        {/* Bottom Theme, Profile & Logout */}
        <div className="space-y-3 border-t border-slate-100 p-3.5 dark:border-slate-800">
          {!isSupabaseConfigured && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/50 dark:text-amber-300">
              Local preview mode
            </div>
          )}
          <ThemeToggle variant="segmented" />
          <div className="px-2">
            <p className="truncate text-sm font-bold text-slate-900 dark:text-slate-100">
              {profile.pharmacist_name || profile.pharmacy_name}
            </p>
            <p className="truncate text-xs text-slate-500 dark:text-slate-400">
              {profile.location || 'Accra, Ghana'}
            </p>
          </div>
          <button
            type="button"
            onClick={onSignOut}
            className="flex min-h-12 w-full items-center gap-3 rounded-2xl px-4 py-2.5 text-sm font-bold text-slate-600 transition hover:bg-red-50 hover:text-red-700 dark:text-slate-300 dark:hover:bg-red-950/50 dark:hover:text-red-300"
          >
            <LogOut className="h-5 w-5" />
            Log Out
          </button>
        </div>
      </aside>

      {/* Mobile Header */}
      <header className="sticky top-0 z-30 flex items-center justify-between bg-gradient-to-r from-teal-700 to-sky-700 px-4 py-3 text-white shadow-md dark:from-teal-800 dark:to-sky-900 lg:hidden">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-teal-700">
            <Cross className="h-5 w-5 fill-teal-700" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-base font-extrabold leading-tight">
              PharmaMate POS
            </p>
            <p className="truncate text-[11px] text-teal-100">
              {profile.pharmacy_name}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {!isSupabaseConfigured && (
            <span className="rounded-full bg-amber-400/25 px-2.5 py-1 text-[11px] font-bold text-amber-100 ring-1 ring-amber-200/40">
              Preview
            </span>
          )}
          <ThemeToggle variant="header" />
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 pb-24 lg:ml-68 lg:pb-8">
        <div className="mx-auto max-w-7xl px-3 py-4 sm:px-6 sm:py-6">
          {children}
        </div>
      </main>

      {/* Mobile Bottom Navigation */}
      <nav
        className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] shadow-[0_-4px_20px_rgba(15,23,42,0.08)] backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/95 lg:hidden"
        aria-label="Primary navigation"
      >
        <div className="grid grid-cols-5">
          {MOBILE_PRIMARY_PATHS.map((path) => {
            const item = NAV_ITEMS.find((n) => n.to === path)!;
            const Icon = item.icon;
            return (
              <NavLink
                key={path}
                to={path}
                className={({ isActive }) =>
                  `relative flex min-h-16 flex-col items-center justify-center gap-1 px-1 py-2 text-[11px] font-bold transition ${
                    isActive
                      ? 'text-teal-700 dark:text-teal-300'
                      : 'text-slate-500 dark:text-slate-400'
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <div
                      className={`relative flex h-8 w-12 items-center justify-center rounded-full transition ${
                        isActive ? 'bg-teal-100 dark:bg-teal-950/80' : ''
                      }`}
                    >
                      <Icon className="h-5 w-5" />
                      {path === '/medicines' && alertCount > 0 && (
                        <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-extrabold text-white">
                          {alertCount > 99 ? '99+' : alertCount}
                        </span>
                      )}
                    </div>
                    <span>{item.shortLabel}</span>
                  </>
                )}
              </NavLink>
            );
          })}

          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            className={`flex min-h-16 flex-col items-center justify-center gap-1 px-1 py-2 text-[11px] font-bold transition ${
              isSecondaryActive || moreOpen
                ? 'text-teal-700 dark:text-teal-300'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <div
              className={`flex h-8 w-12 items-center justify-center rounded-full transition ${
                isSecondaryActive || moreOpen ? 'bg-teal-100 dark:bg-teal-950/80' : ''
              }`}
            >
              <Menu className="h-5 w-5" />
            </div>
            <span>More</span>
          </button>
        </div>
      </nav>

      {/* Mobile "More" Drawer */}
      {moreOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end bg-slate-900/55 backdrop-blur-xs lg:hidden"
          role="dialog"
          aria-modal="true"
          onClick={() => setMoreOpen(false)}
        >
          <div
            className="w-full rounded-t-3xl bg-white p-5 pb-8 shadow-2xl dark:border-t dark:border-slate-800 dark:bg-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <p className="text-lg font-extrabold text-slate-900 dark:text-slate-100">
                More Options
              </p>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                aria-label="Close menu"
              >
                <X className="h-6 w-6" />
              </button>
            </div>
            <div className="mb-3">
              <ThemeToggle variant="segmented" />
            </div>
            <div className="space-y-2">
              {secondaryItems.map((item) => {
                const Icon = item.icon;
                const active = location.pathname === item.to;
                return (
                  <button
                    key={item.to}
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      navigate(item.to);
                    }}
                    className={`flex min-h-14 w-full items-center gap-3.5 rounded-2xl px-4 text-left text-base font-bold transition ${
                      active
                        ? 'bg-teal-50 text-teal-800 ring-1 ring-teal-200 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/80'
                        : 'bg-slate-50 text-slate-800 hover:bg-slate-100 dark:bg-slate-800/70 dark:text-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="h-5 w-5 text-teal-700 dark:text-teal-400" />
                    {item.label}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  onSignOut();
                }}
                className="mt-2 flex min-h-14 w-full items-center gap-3.5 rounded-2xl bg-red-50 px-4 text-left text-base font-bold text-red-700 transition hover:bg-red-100 dark:bg-red-950/50 dark:text-red-300 dark:hover:bg-red-950/80"
              >
                <LogOut className="h-5 w-5" />
                Log Out
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
