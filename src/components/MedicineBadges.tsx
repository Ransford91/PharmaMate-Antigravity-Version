import { AlertTriangle, Clock, ShieldAlert } from 'lucide-react';
import { getDaysUntilExpiry, getExpiryStatus, isLowStock } from '../lib/format';
import type { Medicine } from '../types';

interface MedicineBadgesProps {
  medicine: Medicine;
  showRx?: boolean;
  showLowStock?: boolean;
  compact?: boolean;
}

export function MedicineBadges({
  medicine,
  showRx = true,
  showLowStock = true,
  compact = false,
}: MedicineBadgesProps) {
  const expiryStatus = getExpiryStatus(medicine.expiry_date);
  const daysLeft = getDaysUntilExpiry(medicine.expiry_date);
  const lowStock = isLowStock(medicine.stock_quantity);
  const sizeClass = compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-xs';

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {expiryStatus === 'expired' && (
        <span
          className={`inline-flex items-center gap-1 rounded-full bg-red-600 font-bold text-white shadow-sm ${sizeClass}`}
        >
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          Expired
        </span>
      )}

      {expiryStatus === 'expiring' && (
        <span
          className={`inline-flex items-center gap-1 rounded-full bg-orange-500 font-bold text-white shadow-sm ${sizeClass}`}
        >
          <Clock className="h-3.5 w-3.5 shrink-0" />
          {daysLeft === 0 ? 'Expires today' : `Expiring in ${daysLeft}d`}
        </span>
      )}

      {showLowStock && lowStock && (
        <span
          className={`inline-flex items-center gap-1 rounded-full border border-red-200 bg-red-50 font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300 ${sizeClass}`}
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          {medicine.stock_quantity === 0
            ? 'Out of stock'
            : `Low Stock (${medicine.stock_quantity})`}
        </span>
      )}

      {showRx && medicine.requires_prescription && (
        <span
          className={`inline-flex items-center rounded-full border border-sky-200 bg-sky-50 font-bold text-sky-700 dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-300 ${sizeClass}`}
        >
          Rx
        </span>
      )}
    </div>
  );
}
