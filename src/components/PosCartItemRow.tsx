import { useState } from 'react';
import { Clock, FileText, Minus, Plus, Trash2 } from 'lucide-react';
import { formatDate, formatGHS, getExpiryStatus } from '../lib/format';
import type { CartItem } from '../types';

const DOSAGE_PRESETS = [
  '1 tab 3x daily',
  '1 tab 2x daily',
  '2 tabs 3x daily',
];

interface PosCartItemRowProps {
  item: CartItem;
  cartKey: string;
  onUpdateQty: (cartKey: string, delta: number) => void;
  onRemove: (cartKey: string) => void;
  onDosageChange: (cartKey: string, dosage: string) => void;
}

export function PosCartItemRow({
  item,
  cartKey,
  onUpdateQty,
  onRemove,
  onDosageChange,
}: PosCartItemRowProps) {
  const [dosageOpen, setDosageOpen] = useState(false);

  const unitPrice = item.unit_price ?? item.medicine.selling_price;
  const lineTotal = unitPrice * item.quantity;
  const expStatus = getExpiryStatus(item.medicine.expiry_date);
  const hasDosage = item.dosage_instruction.trim().length > 0;

  return (
    <div
      data-testid="pos-cart-item"
      className={`rounded-xl border px-2.5 py-1.5 transition ${
        expStatus === 'expiring'
          ? 'border-orange-300 bg-orange-50/50 dark:border-orange-700/80 dark:bg-orange-950/25'
          : 'border-slate-200/90 bg-slate-50/70 dark:border-slate-700/70 dark:bg-slate-800/50'
      }`}
    >
      {/* Row 1: Single-line medicine name + badges | Line total + Remove */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <p
            title={item.medicine.name}
            className="truncate text-[13px] font-extrabold leading-tight text-slate-900 dark:text-slate-100"
          >
            {item.medicine.name}
          </p>
          {item.unit_label && (
            <span className="shrink-0 rounded bg-teal-100 px-1.5 py-0.5 text-[10px] font-bold leading-none text-teal-800 dark:bg-teal-950 dark:text-teal-300">
              {item.unit_label}
            </span>
          )}
          {item.medicine.requires_prescription && (
            <span className="shrink-0 rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-bold leading-none text-sky-700 dark:bg-sky-950 dark:text-sky-300">
              Rx
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <p className="text-[13px] font-extrabold text-teal-800 tabular-nums dark:text-teal-300">
            {formatGHS(lineTotal)}
          </p>
          <button
            type="button"
            onClick={() => onRemove(cartKey)}
            className="flex h-6.5 w-6.5 items-center justify-center rounded-md text-slate-400 transition hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/50 dark:hover:text-red-400"
            aria-label={`Remove ${item.medicine.name}`}
            title={`Remove ${item.medicine.name}`}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Row 2: Unit price • Batch • Expiry | Dosage toggle + Compact qty stepper */}
      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[11px] leading-tight text-slate-500 dark:text-slate-400">
          <span className="font-semibold text-slate-600 tabular-nums dark:text-slate-300">
            {formatGHS(unitPrice)}
            {item.tablets_per_unit && item.tablets_per_unit > 1
              ? ` (${item.quantity * item.tablets_per_unit}t)`
              : '/ea'}
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
            •
          </span>
          <span className="font-mono text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">
            {item.medicine.batch_number}
          </span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
            •
          </span>
          <span
            className={`inline-flex items-center gap-0.5 font-semibold ${
              expStatus === 'expiring'
                ? 'text-orange-700 dark:text-orange-300'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {expStatus === 'expiring' && <Clock className="h-3 w-3 shrink-0" />}
            Exp {formatDate(item.medicine.expiry_date)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setDosageOpen((prev) => !prev)}
            aria-expanded={dosageOpen}
            title={hasDosage ? item.dosage_instruction : 'Add optional dosage instruction'}
            className={`inline-flex max-w-[116px] items-center gap-1 truncate rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold transition ${
              hasDosage
                ? 'bg-teal-50 text-teal-800 ring-1 ring-teal-200/80 hover:bg-teal-100 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/80'
                : 'text-slate-500 hover:bg-white hover:text-teal-700 dark:text-slate-400 dark:hover:bg-slate-900 dark:hover:text-teal-300'
            }`}
          >
            <FileText className="h-3 w-3 shrink-0" />
            <span className="truncate">
              {hasDosage ? item.dosage_instruction : dosageOpen ? 'Hide' : 'Dosage'}
            </span>
          </button>

          <div className="inline-flex items-center gap-0.5 rounded-lg border border-slate-200/90 bg-white p-0.5 shadow-2xs dark:border-slate-700 dark:bg-slate-900">
            <button
              type="button"
              onClick={() => onUpdateQty(cartKey, -1)}
              className="flex h-6 w-6 items-center justify-center rounded-md text-slate-700 transition hover:bg-slate-100 active:scale-95 dark:text-slate-200 dark:hover:bg-slate-800"
              aria-label={`Decrease quantity for ${item.medicine.name}`}
            >
              <Minus className="h-3 w-3" />
            </button>
            <span className="min-w-5 text-center text-xs font-extrabold text-slate-900 tabular-nums dark:text-slate-100">
              {item.quantity}
            </span>
            <button
              type="button"
              onClick={() => onUpdateQty(cartKey, 1)}
              className="flex h-6 w-6 items-center justify-center rounded-md bg-teal-700 text-white transition hover:bg-teal-800 active:scale-95 dark:bg-teal-600 dark:hover:bg-teal-500"
              aria-label={`Increase quantity for ${item.medicine.name}`}
            >
              <Plus className="h-3 w-3" />
            </button>
          </div>
        </div>
      </div>

      {/* Optional Collapsible Dosage Editor */}
      {dosageOpen && (
        <div className="mt-1.5 space-y-1.5 border-t border-slate-200/70 pt-1.5 dark:border-slate-700/70">
          <input
            type="text"
            value={item.dosage_instruction}
            onChange={(e) => onDosageChange(cartKey, e.target.value)}
            placeholder="Dosage: e.g. 1 tablet 3x daily"
            aria-label={`Dosage instruction for ${item.medicine.name}`}
            className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-900 outline-none transition focus:border-teal-600 focus:ring-2 focus:ring-teal-200 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:ring-teal-900"
          />
          <div className="flex flex-wrap gap-1">
            {DOSAGE_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => onDosageChange(cartKey, preset)}
                className="rounded-md bg-white px-2 py-0.5 text-[10px] font-semibold text-teal-700 ring-1 ring-teal-200/80 transition hover:bg-teal-50 dark:bg-slate-900 dark:text-teal-300 dark:ring-teal-800/80 dark:hover:bg-teal-950/60"
              >
                {preset}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
