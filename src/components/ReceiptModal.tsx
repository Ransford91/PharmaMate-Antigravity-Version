import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Ban,
  CheckCircle2,
  Cross,
  Loader2,
  MessageCircle,
  Printer,
  RotateCcw,
  X,
} from 'lucide-react';
import { formatSaleUnitWord, roundMoney } from '../lib/breakBulk';
import {
  buildReceiptWhatsAppText,
  buildWhatsAppUrl,
  formatDate,
  formatDateTime,
  formatGHS,
} from '../lib/format';
import { useNotifications } from '../context/NotificationContext';
import { voidSale } from '../lib/store';
import type { Patient, PharmacyProfile, Sale } from '../types';

interface ReceiptModalProps {
  sale: Sale;
  profile: PharmacyProfile;
  patients: Patient[];
  onClose: () => void;
  onSaleVoided?: (updatedSale: Sale) => Promise<void> | void;
  title?: string;
}

const VOID_REASONS = [
  'Wrong item or quantity',
  'Payment failed (MoMo / Card)',
  'Customer changed mind',
  'Returned at counter',
];

function getPaymentBadgeClasses(method: Sale['payment_method']): string {
  switch (method) {
    case 'MTN MoMo':
      return 'bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/70';
    case 'Telecel Cash':
      return 'bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/70';
    case 'Card':
      return 'bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:ring-sky-800/70';
    case 'Credit':
      return 'bg-violet-50 text-violet-700 ring-violet-200 dark:bg-violet-950/60 dark:text-violet-300 dark:ring-violet-800/70';
    default:
      return 'bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70';
  }
}

interface ReceiptDocumentProps {
  sale: Sale;
  profile: PharmacyProfile;
  isPrint?: boolean;
}

function ReceiptDocument({ sale, profile, isPrint = false }: ReceiptDocumentProps) {
  const isVoided = sale.status === 'voided';
  const balanceDue =
    sale.is_credit && !isVoided
      ? Math.max(0, sale.total_amount - sale.credit_paid)
      : 0;
  const lineCount = sale.items.length;

  return (
    <div
      className={`receipt-paper overflow-hidden rounded-2xl border ${
        isPrint
          ? 'border-slate-300 bg-white text-slate-900'
          : 'border-slate-200 bg-white text-slate-900 shadow-sm dark:border-slate-700 dark:bg-slate-950/80 dark:text-slate-100'
      }`}
    >
      {/* Top Accent Bar */}
      <div
        className={`h-1.5 w-full ${
          isVoided
            ? 'bg-red-600'
            : isPrint
              ? 'bg-slate-900'
              : 'bg-gradient-to-r from-teal-700 via-teal-600 to-sky-600'
        }`}
      />

      <div className={isPrint ? 'px-5 py-4' : 'p-5 sm:p-6'}>
        {/* Void Banner */}
        {isVoided && (
          <div
            className={`mb-4 rounded-xl border-2 px-3 py-2 text-center ${
              isPrint
                ? 'border-slate-800 bg-slate-100 text-slate-900'
                : 'border-red-300 bg-red-50 text-red-700 dark:border-red-700 dark:bg-red-950/60 dark:text-red-300'
            }`}
          >
            <p className="text-xs font-extrabold uppercase tracking-[0.12em]">
              Canceled / Void
            </p>
            {sale.void_reason && (
              <p className="mt-0.5 text-xs font-semibold">{sale.void_reason}</p>
            )}
            {sale.voided_at && (
              <p className="mt-0.5 text-[11px] opacity-80 tabular-nums">
                {formatDateTime(sale.voided_at)}
              </p>
            )}
          </div>
        )}

        {/* Pharmacy Header */}
        <div className="flex flex-col items-center text-center">
          <div
            className={`mb-2.5 flex h-10 w-10 items-center justify-center rounded-xl ${
              isPrint
                ? 'border border-slate-300 bg-slate-50 text-slate-900'
                : isVoided
                  ? 'bg-red-50 text-red-600 ring-1 ring-red-200 dark:bg-red-950/70 dark:text-red-300 dark:ring-red-800/70'
                  : 'bg-teal-50 text-teal-700 ring-1 ring-teal-200/80 dark:bg-teal-950/70 dark:text-teal-300 dark:ring-teal-800/70'
            }`}
          >
            <Cross className="h-5 w-5 fill-current" />
          </div>

          <h3
            className={`text-xl font-extrabold tracking-tight ${
              isPrint
                ? 'text-slate-900'
                : 'text-slate-900 dark:text-slate-100'
            }`}
          >
            {profile.pharmacy_name}
          </h3>

          {(profile.location || profile.phone) && (
            <p
              className={`mt-1 text-xs font-medium leading-relaxed ${
                isPrint ? 'text-slate-600' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {[profile.location, profile.phone ? `Tel: ${profile.phone}` : '']
                .filter(Boolean)
                .join(' • ')}
            </p>
          )}

          <span
            className={`mt-2 inline-flex items-center rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
              isPrint
                ? 'border border-slate-300 bg-slate-50 text-slate-700'
                : 'bg-slate-100 text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700'
            }`}
          >
            License No.: {profile.license_number || 'Not set'}
          </span>
        </div>

        {/* Receipt Metadata Card */}
        <div
          className={`mt-4 rounded-xl border p-3.5 ${
            isPrint
              ? 'border-slate-200 bg-slate-50/70'
              : 'border-slate-200/90 bg-slate-50/80 dark:border-slate-800 dark:bg-slate-900/80'
          }`}
        >
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1.25fr_1fr] print:grid-cols-[1.25fr_1fr]">
            <div>
              <p
                className={`text-[10px] font-bold uppercase tracking-wider ${
                  isPrint ? 'text-slate-500' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                Receipt No.
              </p>
              <p className="mt-0.5 whitespace-nowrap font-mono text-[13px] font-bold tracking-tight tabular-nums">
                {sale.receipt_number}
              </p>
            </div>
            <div className="sm:text-right print:text-right">
              <p
                className={`text-[10px] font-bold uppercase tracking-wider ${
                  isPrint ? 'text-slate-500' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                Date &amp; Time
              </p>
              <p className="mt-0.5 whitespace-nowrap text-xs font-semibold tabular-nums">
                {formatDateTime(sale.created_at)}
              </p>
            </div>
          </div>

          <div
            className={`my-2.5 border-t border-dashed ${
              isPrint ? 'border-slate-300' : 'border-slate-200 dark:border-slate-700'
            }`}
          />

          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p
                className={`text-[10px] font-bold uppercase tracking-wider ${
                  isPrint ? 'text-slate-500' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                Patient / Customer
              </p>
              <p className="mt-0.5 truncate text-xs font-bold sm:text-sm">
                {sale.patient_name}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p
                className={`text-[10px] font-bold uppercase tracking-wider ${
                  isPrint ? 'text-slate-500' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                Payment
              </p>
              <span
                className={`mt-0.5 inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-extrabold ${
                  isPrint
                    ? 'border border-slate-300 bg-white text-slate-900'
                    : `ring-1 ${getPaymentBadgeClasses(sale.payment_method)}`
                }`}
              >
                {sale.payment_method}
              </span>
            </div>
          </div>

          {sale.doctor_name && (
            <div
              className={`mt-2.5 border-t border-dashed pt-2 ${
                isPrint ? 'border-slate-300' : 'border-slate-200 dark:border-slate-700'
              }`}
            >
              <p
                className={`text-[10px] font-bold uppercase tracking-wider ${
                  isPrint ? 'text-slate-500' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                Prescribing Doctor
              </p>
              <p className="mt-0.5 text-xs font-semibold">{sale.doctor_name}</p>
            </div>
          )}
        </div>

        {/* Medicines Header */}
        <div
          className={`mt-4 flex items-center justify-between border-b pb-1.5 text-[10px] font-bold uppercase tracking-wider ${
            isPrint
              ? 'border-slate-300 text-slate-500'
              : 'border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-400'
          }`}
        >
          <span>Medicine ({lineCount})</span>
          <span>Amount</span>
        </div>

        {/* Medicines List */}
        <div
          className={`divide-y ${
            isPrint
              ? 'divide-slate-200'
              : 'divide-slate-100 dark:divide-slate-800'
          }`}
        >
          {sale.items.map((item) => (
            <div key={item.id} className="receipt-item-row py-2.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[13px] font-bold leading-snug sm:text-sm">
                    {item.medicine_name}
                    {item.strength ? (
                      <span
                        className={`ml-1 font-semibold ${
                          isPrint
                            ? 'text-slate-600'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {item.strength}
                      </span>
                    ) : null}
                  </p>
                  <p
                    className={`mt-0.5 text-[11px] font-medium tabular-nums ${
                      isPrint ? 'text-slate-600' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {item.unit_type && item.unit_type !== 'item' ? (
                      roundMoney(item.quantity * item.unit_price) !== roundMoney(item.line_total) ? (
                        <>
                          {item.quantity} {formatSaleUnitWord(item.unit_type, item.quantity)}{' '}
                          (split batch portion)
                        </>
                      ) : (
                        <>
                          {item.quantity} {formatSaleUnitWord(item.unit_type, item.quantity)} ×{' '}
                          {formatGHS(item.unit_price)}
                          {(item.unit_type === 'strip' || item.unit_type === 'pack') &&
                          typeof item.units_deducted === 'number' &&
                          item.units_deducted > 0
                            ? ` (${item.units_deducted} ${item.units_deducted === 1 ? 'tablet' : 'tablets'})`
                            : ''}
                        </>
                      )
                    ) : (
                      <>
                        {item.quantity} × {formatGHS(item.unit_price)}
                      </>
                    )}
                  </p>
                </div>
                <p
                  className={`shrink-0 whitespace-nowrap text-[13px] font-extrabold tabular-nums sm:text-sm ${
                    isVoided
                      ? 'text-slate-400 line-through'
                      : isPrint
                        ? 'text-slate-900'
                        : 'text-slate-900 dark:text-slate-100'
                  }`}
                >
                  {formatGHS(item.line_total)}
                </p>
              </div>

              {item.dosage_instruction && (
                <div className="mt-1.5">
                  <span
                    className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                      isPrint
                        ? 'border-l-2 border-slate-700 bg-slate-100 text-slate-800'
                        : 'bg-teal-50 text-teal-800 ring-1 ring-teal-200/70 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/60'
                    }`}
                  >
                    Dosage: {item.dosage_instruction}
                  </span>
                </div>
              )}

              <p
                className={`mt-1 font-mono text-[10px] tracking-tight tabular-nums ${
                  isPrint ? 'text-slate-500' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                Batch: {item.batch_number} • Exp: {formatDate(item.expiry_date)}
              </p>
            </div>
          ))}
        </div>

        {/* Summary & Total */}
        <div
          className={`mt-3 rounded-xl border p-3.5 ${
            isPrint
              ? 'border-slate-800 bg-slate-50'
              : isVoided
                ? 'border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900/70'
                : 'border-teal-200/90 bg-gradient-to-r from-teal-50/90 to-emerald-50/50 dark:border-teal-800/70 dark:from-teal-950/50 dark:to-slate-900/80'
          }`}
        >
          <div
            className={`mb-2 flex items-center justify-between text-[11px] font-semibold ${
              isPrint ? 'text-slate-600' : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <span>Items Sold</span>
            <span className="tabular-nums">
              {sale.items_count} {sale.items_count === 1 ? 'item' : 'items'}
            </span>
          </div>

          <div
            className={`flex items-baseline justify-between border-t border-dashed pt-2 ${
              isPrint
                ? 'border-slate-300'
                : isVoided
                  ? 'border-slate-300 dark:border-slate-700'
                  : 'border-teal-200 dark:border-teal-800/80'
            }`}
          >
            <span className="text-sm font-extrabold uppercase tracking-wider">
              Total
            </span>
            <span
              className={`text-xl font-extrabold tracking-tight tabular-nums ${
                isVoided
                  ? 'text-slate-400 line-through'
                  : isPrint
                    ? 'text-slate-900'
                    : 'text-teal-800 dark:text-teal-300'
              }`}
            >
              {formatGHS(sale.total_amount)}
            </span>
          </div>

          {sale.is_credit && !isVoided && (
            <div
              className={`mt-2 space-y-1 border-t border-dashed pt-2 text-xs ${
                isPrint
                  ? 'border-slate-300'
                  : 'border-teal-200 dark:border-teal-800/70'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className={isPrint ? 'text-slate-600' : 'text-slate-600 dark:text-slate-400'}>
                  Amount Paid
                </span>
                <span className="font-bold tabular-nums">
                  {formatGHS(sale.credit_paid)}
                </span>
              </div>
              <div
                className={`flex items-center justify-between font-extrabold ${
                  isPrint
                    ? 'text-slate-900'
                    : 'text-red-700 dark:text-red-300'
                }`}
              >
                <span>Credit Balance Owed</span>
                <span className="tabular-nums">{formatGHS(balanceDue)}</span>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className={`mt-4 border-t border-dashed pt-3 text-center ${
            isPrint ? 'border-slate-300' : 'border-slate-200 dark:border-slate-800'
          }`}
        >
          <p
            className={`text-xs font-medium ${
              isPrint ? 'text-slate-700' : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            {isVoided
              ? 'This sale was canceled and stock has been returned.'
              : `Thank you for choosing ${profile.pharmacy_name}. Get well soon!`}
          </p>
          <p
            className={`mt-1.5 font-mono text-[10px] tracking-wide ${
              isPrint ? 'text-slate-400' : 'text-slate-400 dark:text-slate-500'
            }`}
          >
            PharmaMate POS • {sale.receipt_number}
          </p>
        </div>
      </div>
    </div>
  );
}

export function ReceiptModal({
  sale: initialSale,
  profile,
  patients,
  onClose,
  onSaleVoided,
  title = 'Sale Receipt',
}: ReceiptModalProps) {
  const notify = useNotifications();
  const [sale, setSale] = useState<Sale>(initialSale);
  const matchedPatient = sale.patient_id
    ? patients.find((p) => p.id === sale.patient_id)
    : undefined;
  const [whatsappPhone, setWhatsappPhone] = useState(matchedPatient?.phone ?? '');
  const [showPhonePrompt, setShowPhonePrompt] = useState(false);

  // Cancel / Void confirmation state
  const [confirmVoidOpen, setConfirmVoidOpen] = useState(false);
  const [voidReason, setVoidReason] = useState(VOID_REASONS[0]);
  const [voiding, setVoiding] = useState(false);
  const [voidError, setVoidError] = useState('');

  const isVoided = sale.status === 'voided';

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || voiding) return;
      if (confirmVoidOpen) {
        setConfirmVoidOpen(false);
        setVoidError('');
      } else {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmVoidOpen, onClose, voiding]);

  const handlePrint = () => {
    window.print();
  };

  const handleWhatsAppShare = () => {
    const text = buildReceiptWhatsAppText(sale, profile);
    const url = buildWhatsAppUrl(text, whatsappPhone.trim() || undefined);
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleConfirmVoid = async () => {
    if (voiding) return;
    setVoiding(true);
    setVoidError('');
    try {
      const voidedAt = await voidSale(sale.id, voidReason);
      const updatedSale: Sale = {
        ...sale,
        status: 'voided',
        void_reason: voidReason.trim() || 'Canceled by pharmacist',
        voided_at: voidedAt,
      };
      setSale(updatedSale);
      setConfirmVoidOpen(false);
      await onSaleVoided?.(updatedSale);
      notify.success(
        'Sale voided successfully!',
        `Receipt ${sale.receipt_number} canceled and stock restored.`
      );
    } catch (err) {
      const classified = notify.notifyError('Void sale', err);
      setVoidError(classified.message);
    } finally {
      setVoiding(false);
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-xs sm:p-6"
        role="dialog"
        aria-modal="true"
        aria-labelledby="receipt-modal-title"
        onClick={() => {
          if (!voiding) onClose();
        }}
      >
        <div
          className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-3xl bg-slate-100 shadow-2xl dark:border dark:border-slate-700 dark:bg-slate-900"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Top Modal Header */}
          <div
            className={`flex items-center justify-between px-5 py-4 text-white ${
              isVoided
                ? 'bg-red-700 dark:bg-red-900'
                : 'bg-teal-700 dark:bg-teal-800'
            }`}
          >
            <div className="flex items-center gap-2.5">
              {isVoided ? (
                <Ban className="h-6 w-6 text-red-200" />
              ) : (
                <CheckCircle2 className="h-6 w-6 text-teal-200" />
              )}
              <div>
                <h2
                  id="receipt-modal-title"
                  className="text-lg font-extrabold leading-tight"
                >
                  {isVoided ? 'Sale Canceled (Voided)' : title}
                </h2>
                <p
                  className={`text-xs font-medium ${
                    isVoided ? 'text-red-100' : 'text-teal-100'
                  }`}
                >
                  {sale.receipt_number}
                  {isVoided
                    ? ' • Stock restored'
                    : title === 'Sale Complete!'
                      ? ' • Saved & stock deducted'
                      : ''}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/15 text-white transition hover:bg-white/25"
              aria-label="Close receipt window"
              title="Close receipt (does not cancel sale)"
            >
              <X className="h-6 w-6" />
            </button>
          </div>

          {/* Modal Body */}
          <div className="flex-1 overflow-y-auto p-4 sm:p-5">
            {confirmVoidOpen ? (
              <div className="space-y-4 rounded-2xl bg-white p-5 shadow-sm dark:bg-slate-950/60">
                <div className="rounded-2xl border-2 border-red-200 bg-red-50 p-4 dark:border-red-800/70 dark:bg-red-950/40">
                  <div className="flex items-start gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-600 text-white">
                      <RotateCcw className="h-5 w-5" />
                    </div>
                    <div>
                      <h3 className="text-base font-extrabold text-red-900 dark:text-red-200">
                        Cancel this sale and restore stock?
                      </h3>
                      <p className="mt-1 text-sm font-medium text-red-800/90 dark:text-red-300">
                        This will return{' '}
                        <span className="font-extrabold">
                          {sale.items_count}{' '}
                          {sale.items_count === 1 ? 'item' : 'items'}
                        </span>{' '}
                        back to stock and remove{' '}
                        <span className="font-extrabold tabular-nums">
                          {formatGHS(sale.total_amount)}
                        </span>{' '}
                        from your sales totals. The receipt stays marked as canceled for your records.
                      </p>
                    </div>
                  </div>
                </div>

                <div>
                  <p className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                    Reason for canceling
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {VOID_REASONS.map((reason) => {
                      const active = voidReason === reason;
                      return (
                        <button
                          key={reason}
                          type="button"
                          onClick={() => setVoidReason(reason)}
                          className={`min-h-11 rounded-xl border px-3 py-2 text-left text-xs font-bold transition ${
                            active
                              ? 'border-red-600 bg-red-600 text-white shadow-xs'
                              : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-red-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                          }`}
                        >
                          {reason}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {voidError && (
                  <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
                    {voidError}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2.5 pt-1 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={voiding}
                    onClick={() => {
                      setConfirmVoidOpen(false);
                      setVoidError('');
                    }}
                    className="min-h-12 rounded-2xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                  >
                    Keep Sale
                  </button>
                  <button
                    type="button"
                    disabled={voiding}
                    onClick={() => void handleConfirmVoid()}
                    className="flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-red-600 px-4 text-sm font-extrabold text-white shadow-sm transition hover:bg-red-700 disabled:opacity-60"
                  >
                    {voiding ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <RotateCcw className="h-4 w-4" />
                    )}
                    Cancel &amp; Restore Stock
                  </button>
                </div>
              </div>
            ) : (
              <>
                <ReceiptDocument sale={sale} profile={profile} />

                {/* Optional WhatsApp Phone Input */}
                {showPhonePrompt && (
                  <div className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-3.5 dark:border-emerald-800/70 dark:bg-emerald-950/40">
                    <label
                      htmlFor="receipt-whatsapp-phone"
                      className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-emerald-900 dark:text-emerald-300"
                    >
                      Patient WhatsApp Number (optional)
                    </label>
                    <input
                      id="receipt-whatsapp-phone"
                      type="tel"
                      value={whatsappPhone}
                      onChange={(e) => setWhatsappPhone(e.target.value)}
                      placeholder="e.g. 0244123456"
                      className="h-12 w-full rounded-xl border border-emerald-300 bg-white px-4 text-base text-slate-900 outline-none transition focus:border-emerald-600 focus:ring-2 focus:ring-emerald-200 dark:border-emerald-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-emerald-500 dark:focus:bg-slate-900 dark:focus:ring-emerald-900"
                    />
                    <p className="mt-1 text-xs text-emerald-800 dark:text-emerald-300/90">
                      Leave empty to pick any contact directly in WhatsApp.
                    </p>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Big Action Buttons */}
          {!confirmVoidOpen && (
            <div className="space-y-2.5 border-t border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-950/60">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={handlePrint}
                  className="flex min-h-13 items-center justify-center gap-2 rounded-2xl bg-sky-600 px-4 py-3 text-base font-bold text-white shadow-sm transition hover:bg-sky-700 active:scale-[0.99]"
                >
                  <Printer className="h-5 w-5" />
                  Print Receipt
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!showPhonePrompt && !whatsappPhone) {
                      setShowPhonePrompt(true);
                      return;
                    }
                    handleWhatsAppShare();
                  }}
                  className="flex min-h-13 items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-base font-bold text-white shadow-sm transition hover:bg-emerald-700 active:scale-[0.99]"
                >
                  <MessageCircle className="h-5 w-5" />
                  {showPhonePrompt || whatsappPhone
                    ? 'Send via WhatsApp'
                    : 'Share on WhatsApp'}
                </button>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="flex min-h-12 w-full items-center justify-center rounded-2xl border border-slate-300 bg-white px-4 py-2.5 text-base font-bold text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                Done
              </button>
              {!isVoided && (
                <button
                  type="button"
                  onClick={() => {
                    setVoidError('');
                    setConfirmVoidOpen(true);
                  }}
                  className="flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold text-red-600 transition hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Cancel / Void Sale &amp; Restore Stock
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Print-only Portal: prints ONLY the receipt cleanly with zero blank pages */}
      {typeof document !== 'undefined' &&
        createPortal(
          <div id="receipt-print-portal" className="hidden print:block" aria-hidden="true">
            <ReceiptDocument sale={sale} profile={profile} isPrint />
          </div>,
          document.body
        )}
    </>
  );
}
