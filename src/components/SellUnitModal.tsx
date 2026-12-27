import { useEffect, useMemo, useState } from 'react';
import { Minus, Plus, X } from 'lucide-react';
import {
  getBreakBulkOptions,
  type BreakBulkConfig,
  type BreakBulkSellOption,
} from '../lib/breakBulk';
import { formatGHS } from '../lib/format';
import type { Medicine } from '../types';

interface SellUnitModalProps {
  medicine: Medicine;
  config: BreakBulkConfig;
  availableTablets: number;
  onClose: () => void;
  onAdd: (option: BreakBulkSellOption, quantity: number) => void;
}

export function SellUnitModal({
  medicine,
  config,
  availableTablets,
  onClose,
  onAdd,
}: SellUnitModalProps) {
  const options = useMemo(() => getBreakBulkOptions(config), [config]);

  const initialOption =
    options.find((opt) => availableTablets >= opt.tabletsPerUnit) ?? options[0];

  const [selectedUnit, setSelectedUnit] = useState(initialOption.unit);
  const [quantity, setQuantity] = useState(1);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const activeOption =
    options.find((opt) => opt.unit === selectedUnit) ?? options[0];

  const maxQty = Math.floor(availableTablets / activeOption.tabletsPerUnit);
  const canAdd = maxQty >= 1 && quantity >= 1 && quantity <= maxQty;
  const lineTotal = activeOption.price * quantity;
  const unitWord = quantity === 1 ? activeOption.singularWord : activeOption.pluralWord;

  const handleSelectOption = (option: BreakBulkSellOption) => {
    const nextMax = Math.floor(availableTablets / option.tabletsPerUnit);
    if (nextMax < 1) return;
    setSelectedUnit(option.unit);
    setQuantity((prev) => Math.max(1, Math.min(prev, nextMax)));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/55 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sell-unit-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-t-3xl bg-white p-5 pb-7 shadow-2xl dark:border dark:border-slate-700 dark:bg-slate-900 sm:rounded-3xl sm:p-7"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <h2
            id="sell-unit-modal-title"
            className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100"
          >
            {medicine.name}
            {medicine.strength ? ` ${medicine.strength}` : ''}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Unit Selector */}
        <p className="mt-5 text-lg font-extrabold text-slate-900 dark:text-slate-100">
          How are you selling?
        </p>

        <div className="mt-3.5 grid grid-cols-3 gap-2.5 sm:gap-3">
          {options.map((opt) => {
            const selected = opt.unit === selectedUnit;
            const optMax = Math.floor(availableTablets / opt.tabletsPerUnit);
            const disabled = optMax < 1;

            return (
              <button
                key={opt.unit}
                type="button"
                disabled={disabled}
                onClick={() => handleSelectOption(opt)}
                className={`flex min-h-24 flex-col items-center justify-center rounded-2xl px-2 py-3 text-center transition active:scale-[0.98] ${
                  disabled
                    ? 'cursor-not-allowed border border-slate-200 bg-slate-50 text-slate-400 opacity-60 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-600'
                    : selected
                      ? 'border-2 border-teal-700 bg-teal-50/70 text-teal-800 shadow-xs dark:border-teal-400 dark:bg-teal-950/70 dark:text-teal-200'
                      : 'border border-slate-200 bg-white text-slate-900 hover:border-teal-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-100 dark:hover:border-teal-500/70'
                }`}
              >
                <span className="text-sm font-extrabold leading-tight sm:text-base">
                  {opt.label}
                </span>
                <span
                  className={`mt-1.5 text-sm font-extrabold sm:text-base ${
                    disabled
                      ? 'text-slate-400 dark:text-slate-600'
                      : selected
                        ? 'text-teal-800 dark:text-teal-300'
                        : 'text-slate-900 dark:text-slate-100'
                  }`}
                >
                  {formatGHS(opt.price)}
                </span>
                {disabled && (
                  <span className="mt-1 text-[10px] font-bold text-red-500 dark:text-red-400">
                    Not enough
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Availability + Quantity Stepper */}
        <div className="mt-6 flex items-center justify-between gap-4">
          <p className="text-base font-medium text-slate-500 dark:text-slate-400">
            <span className="font-bold text-slate-700 dark:text-slate-200">
              {availableTablets.toLocaleString('en-GH')}
            </span>{' '}
            {availableTablets === 1 ? 'tablet' : 'tablets'} available
          </p>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setQuantity((q) => Math.max(1, q - 1))}
              disabled={quantity <= 1}
              className="flex h-12 w-12 items-center justify-center rounded-2xl border border-slate-200 bg-white text-slate-700 transition hover:bg-slate-100 active:scale-95 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              aria-label="Decrease quantity"
            >
              <Minus className="h-5 w-5" />
            </button>
            <span className="min-w-8 text-center text-xl font-extrabold text-slate-900 dark:text-slate-100">
              {quantity}
            </span>
            <button
              type="button"
              onClick={() => setQuantity((q) => Math.min(maxQty, q + 1))}
              disabled={quantity >= maxQty}
              className="flex h-12 w-12 items-center justify-center rounded-2xl border border-slate-200 bg-white text-slate-900 transition hover:bg-slate-100 active:scale-95 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
              aria-label="Increase quantity"
            >
              <Plus className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Primary Add Button */}
        <button
          type="button"
          disabled={!canAdd}
          onClick={() => onAdd(activeOption, quantity)}
          className="mt-6 flex min-h-14 w-full items-center justify-center gap-2.5 rounded-2xl bg-teal-700 px-5 py-3.5 text-lg font-extrabold text-white shadow-lg shadow-teal-700/20 transition hover:bg-teal-800 active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-slate-300 disabled:shadow-none dark:bg-teal-600 dark:hover:bg-teal-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-500"
        >
          <Plus className="h-5 w-5 stroke-[2.5]" />
          <span>
            Add {quantity} {unitWord} · {formatGHS(lineTotal)}
          </span>
        </button>
      </div>
    </div>
  );
}
