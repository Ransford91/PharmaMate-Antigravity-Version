import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Search,
  Plus,
  Minus,
  Trash2,
  ShieldAlert,
  ShoppingCart,
  CreditCard,
  Banknote,
  Smartphone,
  Wallet,
  X,
  FileText,
  Loader2,
  AlertTriangle,
  Clock,
  Phone,
  User,
  UserPlus,
} from 'lucide-react';
import { MedicineBadges } from '../components/MedicineBadges';
import { ReceiptModal } from '../components/ReceiptModal';
import { SellUnitModal } from '../components/SellUnitModal';
import { useNotifications } from '../context/NotificationContext';
import {
  formatShortGHS,
  formatTabletsPerStrip,
  getBreakBulkConfig,
  type BreakBulkConfig,
  type BreakBulkSellOption,
} from '../lib/breakBulk';
import {
  formatDate,
  formatGHS,
  getExpiryStatus,
  isLowStock,
} from '../lib/format';
import { addPatient, completeSale } from '../lib/store';
import {
  PAYMENT_METHODS,
  type CartItem,
  type Medicine,
  type Patient,
  type PaymentMethod,
  type PharmacyProfile,
  type Sale,
} from '../types';

interface PosPageProps {
  profile: PharmacyProfile;
  medicines: Medicine[];
  patients: Patient[];
  onSaleCompleted: (sale: Sale) => Promise<void>;
}

const DOSAGE_PRESETS = [
  '1 tab 3x daily',
  '1 tab 2x daily',
  '2 tabs 3x daily',
];

const QUICK_CASH_NOTES = [20, 50, 100, 200];

export function PosPage({
  profile,
  medicines,
  patients,
  onSaleCompleted,
}: PosPageProps) {
  const notify = useNotifications();
  const [searchParams, setSearchParams] = useSearchParams();
  const handledSellIdRef = useRef<string | null>(null);

  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Cash');
  const [selectedPatientId, setSelectedPatientId] = useState<string>('');
  const [isAddingNewCustomer, setIsAddingNewCustomer] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');
  const lastCreatedPatientRef = useRef<{ name: string; patient: Patient } | null>(null);
  const [cashReceived, setCashReceived] = useState<string>('');
  const [mobileTab, setMobileTab] = useState<'browse' | 'cart'>('browse');

  // Blocking expired warning modal
  const [expiredWarningMed, setExpiredWarningMed] = useState<Medicine | null>(null);
  // General inline error
  const [errorMsg, setErrorMsg] = useState('');

  // Prescription popup state
  const [showRxModal, setShowRxModal] = useState(false);
  const [rxPatientName, setRxPatientName] = useState('');
  const [rxDoctorName, setRxDoctorName] = useState('');
  const [rxError, setRxError] = useState('');

  // Checkout / Receipt state
  const [submitting, setSubmitting] = useState(false);
  const [completedSale, setCompletedSale] = useState<Sale | null>(null);
  const [lowStockAfterSale, setLowStockAfterSale] = useState<
    Array<{ name: string; remaining: number }>
  >([]);

  // Break Bulk unit selector modal
  const [unitModalTarget, setUnitModalTarget] = useState<{
    medicine: Medicine;
    config: BreakBulkConfig;
  } | null>(null);

  const getCartKey = (item: CartItem) =>
    `${item.medicine.id}::${item.sell_unit ?? 'unit'}`;

  const getTabletsUsedInCart = useCallback(
    (medicineId: string, cartItems: CartItem[] = cart) =>
      cartItems.reduce((sum, item) => {
        if (item.medicine.id !== medicineId) return sum;
        return sum + item.quantity * (item.tablets_per_unit ?? 1);
      }, 0),
    [cart]
  );

  const filteredMedicines = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matches = !q
      ? medicines
      : medicines.filter(
          (m) =>
            m.name.toLowerCase().includes(q) ||
            m.generic_name.toLowerCase().includes(q) ||
            m.brand.toLowerCase().includes(q) ||
            m.batch_number.toLowerCase().includes(q)
        );
    // Keep sellable stock first, out-of-stock next, and expired at the bottom
    const getSortRank = (m: Medicine) => {
      if (getExpiryStatus(m.expiry_date) === 'expired') return 2;
      if (m.stock_quantity <= 0) return 1;
      return 0;
    };
    return [...matches].sort((a, b) => getSortRank(a) - getSortRank(b));
  }, [medicines, search]);

  const cartTotal = useMemo(
    () =>
      cart.reduce(
        (sum, item) => sum + (item.unit_price ?? item.medicine.selling_price) * item.quantity,
        0
      ),
    [cart]
  );

  const totalItemsInCart = useMemo(
    () => cart.reduce((sum, item) => sum + item.quantity, 0),
    [cart]
  );

  const cartHasRx = useMemo(
    () => cart.some((item) => item.medicine.requires_prescription),
    [cart]
  );

  const selectedPatient = useMemo(
    () => patients.find((p) => p.id === selectedPatientId) ?? null,
    [patients, selectedPatientId]
  );

  const handleAddToCart = useCallback(
    (med: Medicine, openMobileCart = false) => {
      setErrorMsg('');

      // HARD BLOCK: Expired medicines can NEVER be sold
      if (getExpiryStatus(med.expiry_date) === 'expired') {
        setExpiredWarningMed(med);
        return;
      }

      if (med.stock_quantity <= 0) {
        setErrorMsg(`${med.name} is out of stock.`);
        return;
      }

      // Break Bulk: open the 3-option "How are you selling?" modal
      const bulkConfig = getBreakBulkConfig(med.id);
      if (bulkConfig) {
        const remainingTablets = med.stock_quantity - getTabletsUsedInCart(med.id);
        if (remainingTablets <= 0) {
          setErrorMsg(`No more tablets left in stock for ${med.name}.`);
          return;
        }
        setUnitModalTarget({ medicine: med, config: bulkConfig });
        return;
      }

      setCart((prev) => {
        const existing = prev.find(
          (item) => item.medicine.id === med.id && !item.sell_unit
        );
        if (existing) {
          if (existing.quantity >= med.stock_quantity) {
            setErrorMsg(`Only ${med.stock_quantity} left in stock for ${med.name}.`);
            return prev;
          }
          return prev.map((item) =>
            getCartKey(item) === getCartKey(existing)
              ? { ...item, quantity: item.quantity + 1 }
              : item
          );
        }
        return [...prev, { medicine: med, quantity: 1, dosage_instruction: '' }];
      });

      if (openMobileCart) {
        setMobileTab('cart');
      }
    },
    [getTabletsUsedInCart]
  );

  // Support direct "Sell" clicks from the Medicines page (/pos?sell=<id>)
  useEffect(() => {
    const sellId = searchParams.get('sell');
    if (!sellId) {
      handledSellIdRef.current = null;
      return;
    }
    if (handledSellIdRef.current === sellId) return;

    const targetMed = medicines.find((m) => m.id === sellId);
    if (!targetMed) return;

    handledSellIdRef.current = sellId;
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('sell');
    setSearchParams(nextParams, { replace: true });
    handleAddToCart(targetMed, true);
  }, [searchParams, setSearchParams, medicines, handleAddToCart]);

  const handleConfirmSellUnit = (
    med: Medicine,
    option: BreakBulkSellOption,
    qtyToAdd: number
  ) => {
    setErrorMsg('');
    const tabletsNeeded = qtyToAdd * option.tabletsPerUnit;

    setCart((prev) => {
      const remaining = med.stock_quantity - getTabletsUsedInCart(med.id, prev);
      if (tabletsNeeded > remaining) {
        setErrorMsg(`Only ${remaining} tablets available for ${med.name}.`);
        return prev;
      }

      const targetKey = `${med.id}::${option.unit}`;
      const existing = prev.find((item) => getCartKey(item) === targetKey);
      if (existing) {
        return prev.map((item) =>
          getCartKey(item) === targetKey
            ? { ...item, quantity: item.quantity + qtyToAdd }
            : item
        );
      }

      return [
        ...prev,
        {
          medicine: med,
          quantity: qtyToAdd,
          dosage_instruction: '',
          sell_unit: option.unit,
          unit_label: option.label,
          unit_price: option.price,
          tablets_per_unit: option.tabletsPerUnit,
        },
      ];
    });

    setUnitModalTarget(null);
  };

  const handleUpdateQty = (cartKey: string, delta: number) => {
    setErrorMsg('');
    setCart((prev) => {
      const target = prev.find((item) => getCartKey(item) === cartKey);
      if (!target) return prev;
      const nextQty = target.quantity + delta;
      if (nextQty > target.quantity) {
        const tabletsPerUnit = target.tablets_per_unit ?? 1;
        const usedOther = getTabletsUsedInCart(
          target.medicine.id,
          prev.filter((i) => getCartKey(i) !== cartKey)
        );
        if (usedOther + nextQty * tabletsPerUnit > target.medicine.stock_quantity) {
          const left = target.medicine.stock_quantity - usedOther - target.quantity * tabletsPerUnit;
          setErrorMsg(
            `Not enough stock for ${target.medicine.name} (${Math.max(0, left)} left).`
          );
          return prev;
        }
      }
      return prev
        .map((item) =>
          getCartKey(item) === cartKey ? { ...item, quantity: nextQty } : item
        )
        .filter((item) => item.quantity > 0);
    });
  };

  const handleRemoveItem = (cartKey: string) => {
    setCart((prev) => prev.filter((item) => getCartKey(item) !== cartKey));
  };

  const handleDosageChange = (cartKey: string, dosage: string) => {
    setCart((prev) =>
      prev.map((item) =>
        getCartKey(item) === cartKey
          ? { ...item, dosage_instruction: dosage }
          : item
      )
    );
  };

  const finalizeSale = async (patientNameOverride?: string, doctorNameOverride?: string) => {
    if (submitting) return;
    setSubmitting(true);
    setErrorMsg('');
    setRxError('');
    try {
      let resolvedPatient = selectedPatient;
      const typedNewName = (
        isAddingNewCustomer ? newCustomerName.trim() || patientNameOverride?.trim() || '' : ''
      );

      if (!resolvedPatient && isAddingNewCustomer && typedNewName) {
        const lowerName = typedNewName.toLowerCase();
        const existingMatch = patients.find(
          (p) => p.name.trim().toLowerCase() === lowerName
        );
        if (existingMatch) {
          resolvedPatient = existingMatch;
        } else if (
          lastCreatedPatientRef.current &&
          lastCreatedPatientRef.current.name === lowerName
        ) {
          resolvedPatient = lastCreatedPatientRef.current.patient;
        } else {
          const created = await addPatient({
            name: typedNewName,
            phone: newCustomerPhone,
          });
          lastCreatedPatientRef.current = { name: lowerName, patient: created };
          resolvedPatient = created;
          setSelectedPatientId(created.id);
        }
      }

      const resolvedPatientName =
        patientNameOverride?.trim() ||
        resolvedPatient?.name ||
        (isAddingNewCustomer && typedNewName ? typedNewName : '') ||
        'Walk-in Customer';

      const sale = await completeSale({
        cart,
        patientId: resolvedPatient?.id ?? null,
        patientName: resolvedPatientName,
        doctorName: doctorNameOverride?.trim() ?? '',
        paymentMethod,
      });

      const tabletsSoldByMed = new Map<string, { name: string; stockBefore: number; sold: number }>();
      for (const item of cart) {
        const used = item.quantity * (item.tablets_per_unit ?? 1);
        const prev = tabletsSoldByMed.get(item.medicine.id) ?? {
          name: item.medicine.name,
          stockBefore: item.medicine.stock_quantity,
          sold: 0,
        };
        prev.sold += used;
        tabletsSoldByMed.set(item.medicine.id, prev);
      }

      const newlyLow = Array.from(tabletsSoldByMed.values())
        .map((entry) => ({
          name: entry.name,
          remaining: Math.max(0, entry.stockBefore - entry.sold),
        }))
        .filter((entry) => isLowStock(entry.remaining));

      setShowRxModal(false);
      setRxPatientName('');
      setRxDoctorName('');
      setCart([]);
      setSelectedPatientId('');
      setIsAddingNewCustomer(false);
      setNewCustomerName('');
      setNewCustomerPhone('');
      lastCreatedPatientRef.current = null;
      setPaymentMethod('Cash');
      setCashReceived('');
      setMobileTab('browse');
      setLowStockAfterSale(newlyLow);
      setCompletedSale(sale);
      await onSaleCompleted(sale);
      notify.success(
        'Sale completed successfully!',
        `Receipt ${sale.receipt_number} • ${formatGHS(sale.total_amount)} (${sale.payment_method}).`
      );
    } catch (err) {
      const classified = notify.notifyError('Complete sale', err);
      if (showRxModal) {
        setRxError(classified.message);
      } else {
        setErrorMsg(classified.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckoutClick = () => {
    setErrorMsg('');
    if (cart.length === 0) {
      setErrorMsg('Please add at least one medicine to the cart.');
      return;
    }

    // Re-verify no expired item slipped into cart
    const expiredItem = cart.find(
      (item) => getExpiryStatus(item.medicine.expiry_date) === 'expired'
    );
    if (expiredItem) {
      setExpiredWarningMed(expiredItem.medicine);
      return;
    }

    if (paymentMethod === 'Credit') {
      if (isAddingNewCustomer) {
        if (!newCustomerName.trim()) {
          setErrorMsg('Please type the customer name for this credit sale.');
          return;
        }
      } else if (!selectedPatient) {
        setIsAddingNewCustomer(true);
        setErrorMsg('Please type the new customer name or pick an existing one.');
        return;
      }
    }

    // Require prescription popup before checkout if ANY item requires prescription
    if (cartHasRx) {
      setRxPatientName(
        selectedPatient?.name ?? (isAddingNewCustomer ? newCustomerName.trim() : '')
      );
      setRxDoctorName('');
      setRxError('');
      setShowRxModal(true);
      return;
    }

    void finalizeSale();
  };

  const handleConfirmRx = () => {
    if (!rxPatientName.trim()) {
      setRxError('Please enter the Patient Name.');
      return;
    }
    if (!rxDoctorName.trim()) {
      setRxError('Please enter the Doctor Name.');
      return;
    }
    void finalizeSale(rxPatientName, rxDoctorName);
  };

  const getPaymentIcon = (method: PaymentMethod) => {
    switch (method) {
      case 'Cash':
        return Banknote;
      case 'MTN MoMo':
      case 'Telecel Cash':
        return Smartphone;
      case 'Card':
        return CreditCard;
      case 'Credit':
        return Wallet;
    }
  };

  const getPaymentButtonClass = (method: PaymentMethod, active: boolean) => {
    if (!active) {
      return 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-slate-600 dark:hover:bg-slate-800';
    }
    switch (method) {
      case 'Cash':
        return 'border-emerald-600 bg-emerald-600 text-white shadow-sm shadow-emerald-600/20 dark:border-emerald-500 dark:bg-emerald-600';
      case 'MTN MoMo':
        return 'border-amber-400 bg-amber-400 text-amber-950 shadow-sm shadow-amber-500/20 dark:border-amber-400 dark:bg-amber-400 dark:text-slate-950';
      case 'Telecel Cash':
        return 'border-rose-600 bg-rose-600 text-white shadow-sm shadow-rose-600/20 dark:border-rose-500 dark:bg-rose-600';
      case 'Card':
        return 'border-sky-600 bg-sky-600 text-white shadow-sm shadow-sky-600/20 dark:border-sky-500 dark:bg-sky-600';
      case 'Credit':
        return 'border-violet-600 bg-violet-600 text-white shadow-sm shadow-violet-600/20 dark:border-violet-500 dark:bg-violet-600';
    }
  };

  const cashReceivedNum = cashReceived.trim() === '' ? null : Number(cashReceived);
  const hasValidCash =
    cashReceivedNum !== null && Number.isFinite(cashReceivedNum) && cashReceivedNum >= 0;
  const cashDiff = hasValidCash ? Number((cashReceivedNum - cartTotal).toFixed(2)) : null;
  const needsCreditCustomer =
    paymentMethod === 'Credit' &&
    !selectedPatient &&
    !(isAddingNewCustomer && newCustomerName.trim().length > 0);
  const cartEmpty = cart.length === 0;

  const cartPanel = (
    <div className="flex flex-col overflow-hidden rounded-3xl border border-slate-200/90 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)]">
      {/* Compact Header */}
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3.5 dark:border-slate-800 sm:px-5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-50 text-teal-700 ring-1 ring-teal-100 dark:bg-teal-950/70 dark:text-teal-300 dark:ring-teal-800/70">
            <ShoppingCart className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-extrabold tracking-tight text-slate-900 dark:text-slate-100 sm:text-lg">
              Current Sale
            </h2>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {totalItemsInCart} {totalItemsInCart === 1 ? 'item' : 'items'} in cart
            </p>
          </div>
        </div>
        {!cartEmpty && (
          <button
            type="button"
            onClick={() => {
              setCart([]);
              setCashReceived('');
              setErrorMsg('');
            }}
            className="min-h-9 rounded-xl px-2.5 text-xs font-bold text-red-600 transition hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/50"
          >
            Clear
          </button>
        )}
      </div>

      {/* Cart Items */}
      <div className="flex-1 space-y-2.5 overflow-y-auto p-3.5 sm:p-4">
        {cartEmpty ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-10 text-center dark:border-slate-700/80 dark:bg-slate-800/40">
            <div className="mb-2.5 flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-slate-300 shadow-xs ring-1 ring-slate-200/70 dark:bg-slate-900 dark:text-slate-600 dark:ring-slate-700">
              <ShoppingCart className="h-6 w-6" />
            </div>
            <p className="text-sm font-extrabold text-slate-700 dark:text-slate-200">
              Cart is empty
            </p>
            <p className="mt-0.5 text-xs font-medium text-slate-500 dark:text-slate-400">
              Tap a medicine to add it
            </p>
          </div>
        ) : (
          cart.map((item) => {
            const cartKey = getCartKey(item);
            const itemPrice = item.unit_price ?? item.medicine.selling_price;
            const expStatus = getExpiryStatus(item.medicine.expiry_date);
            return (
              <div
                key={cartKey}
                className={`rounded-2xl border p-3 transition ${
                  expStatus === 'expiring'
                    ? 'border-orange-300 bg-orange-50/40 dark:border-orange-700/80 dark:bg-orange-950/25'
                    : 'border-slate-200/90 bg-slate-50/60 dark:border-slate-700/70 dark:bg-slate-800/50'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="text-sm font-extrabold text-slate-900 dark:text-slate-100 sm:text-[15px]">
                        {item.medicine.name}
                      </p>
                      {item.unit_label && (
                        <span className="rounded-md bg-teal-100 px-1.5 py-0.5 text-[10px] font-bold text-teal-800 dark:bg-teal-950 dark:text-teal-300">
                          {item.unit_label}
                        </span>
                      )}
                      {item.medicine.requires_prescription && (
                        <span className="rounded-md bg-sky-100 px-1.5 py-0.5 text-[10px] font-bold text-sky-700 dark:bg-sky-950 dark:text-sky-300">
                          Rx
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      {formatGHS(itemPrice)} each
                      {item.tablets_per_unit && item.tablets_per_unit > 1
                        ? ` • ${item.quantity * item.tablets_per_unit} tabs`
                        : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveItem(cartKey)}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/50 dark:hover:text-red-400"
                    aria-label={`Remove ${item.medicine.name}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>

                {/* Compact Batch & Expiry single row */}
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="rounded-md bg-white px-2 py-0.5 font-mono font-semibold text-slate-600 ring-1 ring-slate-200/80 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700">
                    {item.medicine.batch_number}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-semibold ring-1 ${
                      expStatus === 'expiring'
                        ? 'bg-orange-100 text-orange-800 ring-orange-300 dark:bg-orange-950/70 dark:text-orange-300 dark:ring-orange-700'
                        : 'bg-white text-slate-600 ring-slate-200/80 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700'
                    }`}
                  >
                    {expStatus === 'expiring' && <Clock className="h-3 w-3" />}
                    Exp: {formatDate(item.medicine.expiry_date)}
                  </span>
                </div>

                {/* Quantity + / - and Line Total */}
                <div className="mt-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleUpdateQty(cartKey, -1)}
                      className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 shadow-xs transition hover:bg-slate-100 active:scale-95 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-700"
                      aria-label="Decrease quantity"
                    >
                      <Minus className="h-4 w-4" />
                    </button>
                    <span className="min-w-8 text-center text-base font-extrabold text-slate-900 tabular-nums dark:text-slate-100">
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleUpdateQty(cartKey, 1)}
                      className="flex h-9 w-9 items-center justify-center rounded-xl bg-teal-700 text-white shadow-xs transition hover:bg-teal-800 active:scale-95 dark:bg-teal-600 dark:hover:bg-teal-500"
                      aria-label="Increase quantity"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  </div>
                  <p className="text-base font-extrabold text-teal-800 tabular-nums dark:text-teal-300">
                    {formatGHS(itemPrice * item.quantity)}
                  </p>
                </div>

                {/* Compact Dosage instruction */}
                <div className="mt-2.5">
                  <input
                    type="text"
                    value={item.dosage_instruction}
                    onChange={(e) => handleDosageChange(cartKey, e.target.value)}
                    placeholder="Dosage: e.g. 1 tablet 3x daily"
                    aria-label={`Dosage instruction for ${item.medicine.name}`}
                    className="h-9.5 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-900 outline-none transition focus:border-teal-600 focus:ring-2 focus:ring-teal-200 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:ring-teal-900"
                  />
                  <div className="mt-1.5 flex gap-1 overflow-x-auto pb-0.5">
                    {DOSAGE_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => handleDosageChange(cartKey, preset)}
                        className="shrink-0 rounded-md bg-white px-2 py-0.5 text-[10px] font-semibold text-teal-700 ring-1 ring-teal-200/80 transition hover:bg-teal-50 dark:bg-slate-900 dark:text-teal-300 dark:ring-teal-800/80 dark:hover:bg-teal-950/60"
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Compact Checkout Footer */}
      <div
        className={`space-y-3 border-t border-slate-200/80 bg-slate-50/70 p-3.5 transition-opacity dark:border-slate-800 dark:bg-slate-950/50 sm:p-4 ${
          cartEmpty ? 'opacity-70' : 'opacity-100'
        }`}
      >
        {errorMsg && (
          <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {cartHasRx && (
          <div className="flex items-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-[11px] font-bold text-sky-800 dark:border-sky-800/70 dark:bg-sky-950/50 dark:text-sky-300">
            <FileText className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
            Rx item — Patient &amp; Doctor name required at checkout.
          </div>
        )}

        {/* Customer / Patient Selector */}
        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <label
              htmlFor={isAddingNewCustomer ? 'pos-new-customer-name' : 'pos-patient'}
              className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"
            >
              Customer / Patient{' '}
              {paymentMethod === 'Credit' ? (
                <span className="text-violet-700 dark:text-violet-300">(Required)</span>
              ) : (
                '(Optional)'
              )}
            </label>

            {isAddingNewCustomer ? (
              patients.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setIsAddingNewCustomer(false);
                    setErrorMsg('');
                  }}
                  className="text-[11px] font-bold text-teal-700 hover:underline dark:text-teal-300"
                >
                  Pick existing
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={() => {
                  setSelectedPatientId('');
                  setIsAddingNewCustomer(true);
                  setErrorMsg('');
                }}
                className="inline-flex items-center gap-1 text-[11px] font-extrabold text-teal-700 hover:underline dark:text-teal-300"
              >
                <UserPlus className="h-3.5 w-3.5" />
                New customer
              </button>
            )}
          </div>

          {isAddingNewCustomer ? (
            <div
              className={`space-y-2 rounded-2xl border p-2.5 transition ${
                needsCreditCustomer
                  ? 'border-2 border-violet-300 bg-violet-50/60 dark:border-violet-600/80 dark:bg-violet-950/35'
                  : 'border-teal-200 bg-teal-50/50 dark:border-teal-800/70 dark:bg-teal-950/30'
              }`}
            >
              <div className="relative">
                <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
                <input
                  id="pos-new-customer-name"
                  type="text"
                  value={newCustomerName}
                  onChange={(e) => {
                    setNewCustomerName(e.target.value);
                    if (errorMsg) setErrorMsg('');
                  }}
                  placeholder="Type customer full name *"
                  className="h-11 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm font-semibold text-slate-900 outline-none transition placeholder:font-normal placeholder:text-slate-400 focus:border-teal-600 focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:ring-teal-900"
                  autoFocus={paymentMethod === 'Credit'}
                />
              </div>

              <div className="relative">
                <Phone className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
                <input
                  id="pos-new-customer-phone"
                  type="tel"
                  value={newCustomerPhone}
                  onChange={(e) => setNewCustomerPhone(e.target.value)}
                  placeholder="Phone number (optional, e.g. 0244123456)"
                  aria-label="New customer phone number (optional)"
                  className="h-10.5 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-xs font-semibold text-slate-900 outline-none transition placeholder:font-normal placeholder:text-slate-400 focus:border-teal-600 focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:ring-teal-900"
                />
              </div>

              <p className="px-0.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                {paymentMethod === 'Credit'
                  ? 'First-time credit customer — saved automatically to track payment.'
                  : 'New customer will be saved automatically with this sale.'}
              </p>
            </div>
          ) : (
            <>
              <div className="relative">
                <User
                  className={`pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 ${
                    needsCreditCustomer
                      ? 'text-orange-600 dark:text-orange-400'
                      : 'text-slate-400 dark:text-slate-500'
                  }`}
                />
                <select
                  id="pos-patient"
                  value={selectedPatientId}
                  onChange={(e) => {
                    if (e.target.value === '__new__') {
                      setSelectedPatientId('');
                      setIsAddingNewCustomer(true);
                      setErrorMsg('');
                      return;
                    }
                    setSelectedPatientId(e.target.value);
                  }}
                  className={`h-11 w-full rounded-xl bg-white pl-9 pr-3 text-sm font-semibold text-slate-900 outline-none transition dark:bg-slate-900 dark:text-slate-100 dark:focus:bg-slate-900 ${
                    needsCreditCustomer
                      ? 'border-2 border-orange-400 ring-2 ring-orange-100 focus:border-orange-500 dark:border-orange-500/80 dark:ring-orange-950/60'
                      : 'border border-slate-200 focus:border-teal-600 focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:focus:border-teal-500 dark:focus:ring-teal-900'
                  }`}
                >
                  <option value="">Walk-in Customer</option>
                  {patients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.phone ? ` (${p.phone})` : ''}
                    </option>
                  ))}
                  <option value="__new__">+ Add new customer (type name)</option>
                </select>
              </div>
              {needsCreditCustomer && !cartEmpty && (
                <p className="mt-1 text-[11px] font-bold text-orange-700 dark:text-orange-400">
                  Pick a customer above or tap <span className="underline">New customer</span> to type their name.
                </p>
              )}
              {selectedPatient && selectedPatient.amount_owed > 0 && (
                <p className="mt-1 inline-flex items-center gap-1 rounded-md bg-orange-50 px-2 py-0.5 text-[11px] font-bold text-orange-800 ring-1 ring-orange-200/70 dark:bg-orange-950/50 dark:text-orange-300 dark:ring-orange-800/70">
                  Currently owes {formatGHS(selectedPatient.amount_owed)}
                </p>
              )}
            </>
          )}
        </div>

        {/* Color-Coded Payment Methods */}
        <div>
          <p className="mb-1 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Payment Method
          </p>
          <div className="grid grid-cols-2 gap-1.5">
            {PAYMENT_METHODS.map((method) => {
              const Icon = getPaymentIcon(method);
              const active = paymentMethod === method;
              return (
                <button
                  key={method}
                  type="button"
                  onClick={() => setPaymentMethod(method)}
                  className={`flex min-h-10.5 items-center justify-center gap-1.5 rounded-xl border px-2 py-2 text-xs font-extrabold transition active:scale-[0.98] sm:text-sm ${getPaymentButtonClass(
                    method,
                    active
                  )}`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{method}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => {
              setPaymentMethod('Credit');
              if (patients.length === 0 && !selectedPatientId) {
                setIsAddingNewCustomer(true);
              }
            }}
            className={`mt-1.5 flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition active:scale-[0.98] ${getPaymentButtonClass(
              'Credit',
              paymentMethod === 'Credit'
            )}`}
          >
            <Wallet className="h-3.5 w-3.5" />
            Credit (Pay Later)
          </button>
        </div>

        {/* Quick Cash Received / Change Helper (Cash only when cart has items) */}
        {!cartEmpty && paymentMethod === 'Cash' && (
          <div className="rounded-2xl border border-slate-200/90 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label
                htmlFor="pos-cash-received"
                className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"
              >
                Cash Received
              </label>
              {cashReceived !== '' && (
                <button
                  type="button"
                  onClick={() => setCashReceived('')}
                  className="text-[11px] font-bold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                >
                  Clear
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <input
                id="pos-cash-received"
                type="number"
                min="0"
                step="0.5"
                value={cashReceived}
                onChange={(e) => setCashReceived(e.target.value)}
                placeholder="GH¢"
                className="h-9.5 w-24 shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-sm font-bold text-slate-900 tabular-nums outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
              />
              <div className="flex flex-1 gap-1 overflow-x-auto">
                <button
                  type="button"
                  onClick={() => setCashReceived(cartTotal.toFixed(2))}
                  className="shrink-0 rounded-lg bg-slate-100 px-2 py-1.5 text-[11px] font-bold text-slate-700 transition hover:bg-teal-50 hover:text-teal-800 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-teal-950/60 dark:hover:text-teal-300"
                >
                  Exact
                </button>
                {QUICK_CASH_NOTES.map((note) => (
                  <button
                    key={note}
                    type="button"
                    onClick={() => setCashReceived(String(note))}
                    className="shrink-0 rounded-lg bg-slate-100 px-2 py-1.5 text-[11px] font-bold text-slate-700 tabular-nums transition hover:bg-teal-50 hover:text-teal-800 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-teal-950/60 dark:hover:text-teal-300"
                  >
                    {note}
                  </button>
                ))}
              </div>
            </div>

            {cashDiff !== null && (
              <div
                className={`mt-2 flex items-center justify-between rounded-xl px-3 py-1.5 text-xs font-extrabold tabular-nums ${
                  cashDiff >= 0
                    ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                    : 'bg-red-50 text-red-700 dark:bg-red-950/60 dark:text-red-300'
                }`}
              >
                <span>{cashDiff >= 0 ? 'Change to give' : 'Short by'}</span>
                <span>{formatGHS(Math.abs(cashDiff))}</span>
              </div>
            )}
          </div>
        )}

        {/* Soft-Mint Total Summary Strip */}
        <div className="flex items-center justify-between rounded-2xl bg-gradient-to-r from-teal-50/90 to-emerald-50/60 px-4 py-2.5 ring-1 ring-teal-100 dark:from-teal-950/50 dark:to-slate-900/60 dark:ring-teal-800/60">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-teal-800 dark:text-teal-300">
              Total
            </p>
            <p className="text-[11px] font-medium text-teal-700/80 dark:text-teal-300/70">
              {totalItemsInCart} {totalItemsInCart === 1 ? 'item' : 'items'}
            </p>
          </div>
          <span className="text-2xl font-extrabold tracking-tight text-slate-950 tabular-nums dark:text-slate-100">
            {formatGHS(cartTotal)}
          </span>
        </div>

        {/* Complete Sale Button */}
        <button
          type="button"
          onClick={handleCheckoutClick}
          disabled={cartEmpty || submitting}
          className="flex min-h-13 w-full items-center justify-center gap-2 rounded-2xl bg-teal-700 px-5 py-3 text-base font-extrabold text-white shadow-lg shadow-teal-700/20 transition hover:bg-teal-800 active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 disabled:shadow-none dark:bg-teal-600 dark:hover:bg-teal-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-500"
        >
          {submitting ? (
            <Loader2 className="h-5 w-5 animate-spin" />
          ) : (
            <ShoppingCart className="h-5 w-5" />
          )}
          {cartEmpty
            ? 'Add a medicine to sell'
            : `Complete Sale · ${formatGHS(cartTotal)}`}
        </button>
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
            Sell Medicine (POS)
          </h1>
          <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
            Search by medicine name or generic name and tap to add to cart
          </p>
        </div>
      </div>

      {/* Low-stock alert after a completed sale */}
      {lowStockAfterSale.length > 0 && !completedSale && (
        <div className="flex items-start justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 shadow-xs dark:border-amber-700/70 dark:bg-amber-950/50 dark:text-amber-200">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
            <div>
              <p className="font-extrabold">Low stock after last sale</p>
              <p className="mt-0.5 text-xs font-semibold">
                {lowStockAfterSale
                  .map((item) =>
                    item.remaining === 0
                      ? `${item.name} (out of stock)`
                      : `${item.name} (${item.remaining} left)`
                  )
                  .join(' • ')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setLowStockAfterSale([])}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-amber-700 hover:bg-amber-100 dark:text-amber-300 dark:hover:bg-amber-900/60"
            aria-label="Dismiss low stock notice"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Mobile Tab Switcher: Browse vs Cart */}
      <div className="grid grid-cols-2 gap-2 rounded-2xl bg-white p-1.5 shadow-sm ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800 lg:hidden">
        <button
          type="button"
          onClick={() => setMobileTab('browse')}
          className={`min-h-12 rounded-xl text-base font-extrabold transition ${
            mobileTab === 'browse'
              ? 'bg-teal-700 text-white shadow-sm dark:bg-teal-600'
              : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          Medicines ({filteredMedicines.length})
        </button>
        <button
          type="button"
          onClick={() => setMobileTab('cart')}
          className={`flex min-h-12 items-center justify-center gap-2 rounded-xl text-base font-extrabold transition ${
            mobileTab === 'cart'
              ? 'bg-teal-700 text-white shadow-sm dark:bg-teal-600'
              : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          Cart
          {totalItemsInCart > 0 && (
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-extrabold ${
                mobileTab === 'cart'
                  ? 'bg-white text-teal-800'
                  : 'bg-teal-700 text-white dark:bg-teal-600'
              }`}
            >
              {totalItemsInCart}
            </span>
          )}
        </button>
      </div>

      {/* Desktop 2-Column Split */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Search & Medicine Cards */}
        <div
          className={`space-y-4 lg:col-span-7 xl:col-span-8 ${
            mobileTab === 'cart' ? 'hidden lg:block' : 'block'
          }`}
        >
          {/* Big Search Input */}
          <div className="relative">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-6 w-6 -translate-y-1/2 text-teal-700 dark:text-teal-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search medicine name or generic name..."
              className="h-15 w-full rounded-2xl border-2 border-slate-200 bg-white pl-13 pr-12 text-base font-medium text-slate-900 shadow-sm outline-none transition focus:border-teal-600 focus:ring-4 focus:ring-teal-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:ring-teal-950"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                aria-label="Clear search"
              >
                <X className="h-5 w-5" />
              </button>
            )}
          </div>

          {errorMsg && mobileTab === 'browse' && (
            <div className="flex items-start gap-2 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300 lg:hidden">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Medicine Grid */}
          {filteredMedicines.length === 0 ? (
            <div className="rounded-3xl border border-slate-200 bg-white px-6 py-14 text-center dark:border-slate-800 dark:bg-slate-900">
              <p className="text-lg font-bold text-slate-700 dark:text-slate-200">
                No medicines found
              </p>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Try searching with a different name or generic name.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {filteredMedicines.map((med) => {
                const expiryStatus = getExpiryStatus(med.expiry_date);
                const expired = expiryStatus === 'expired';
                const expiring = expiryStatus === 'expiring';
                const outOfStock = med.stock_quantity <= 0;
                const qtyInCart = cart
                  .filter((c) => c.medicine.id === med.id)
                  .reduce((sum, c) => sum + c.quantity, 0);
                const bulkConfig = getBreakBulkConfig(med.id);

                return (
                  <button
                    key={med.id}
                    type="button"
                    onClick={() => handleAddToCart(med)}
                    className={`group flex flex-col rounded-3xl border-2 p-4 text-left transition active:scale-[0.98] ${
                      expired
                        ? 'border-red-300 bg-red-50/70 hover:border-red-500 dark:border-red-800/80 dark:bg-red-950/40 dark:hover:border-red-600'
                        : outOfStock
                          ? 'border-slate-200 bg-slate-100 opacity-75 dark:border-slate-800 dark:bg-slate-900/60'
                          : expiring
                            ? 'border-orange-300 bg-white shadow-sm hover:border-orange-500 dark:border-orange-700/80 dark:bg-slate-900 dark:hover:border-orange-500'
                            : qtyInCart > 0
                              ? 'border-teal-600 bg-teal-50/40 shadow-sm dark:border-teal-500 dark:bg-teal-950/40'
                              : 'border-slate-200 bg-white shadow-sm hover:border-teal-500 hover:shadow-md dark:border-slate-800 dark:bg-slate-900 dark:hover:border-teal-600'
                    }`}
                  >
                    <div className="flex w-full items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-lg font-extrabold leading-snug text-slate-900 dark:text-slate-100">
                          {med.name}
                        </p>
                        <p className="truncate text-sm font-medium text-slate-500 dark:text-slate-400">
                          {med.generic_name}
                          {med.strength ? ` • ${med.strength}` : ''}
                        </p>
                      </div>
                      <p
                        className={`shrink-0 text-lg font-extrabold ${
                          expired
                            ? 'text-red-700 dark:text-red-400'
                            : 'text-teal-700 dark:text-teal-300'
                        }`}
                      >
                        {formatGHS(med.selling_price)}
                        {bulkConfig && (
                          <span className="block text-right text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                            per tablet
                          </span>
                        )}
                      </p>
                    </div>

                    {bulkConfig && (
                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1.5 text-xs">
                        <span className="font-semibold text-teal-800 dark:text-teal-300">
                          Strip ({formatTabletsPerStrip(bulkConfig.tabletsPerStrip)}):{' '}
                          {formatShortGHS(bulkConfig.stripPrice)} • Pack ({bulkConfig.tabletsInPack}):{' '}
                          {formatShortGHS(bulkConfig.packPrice)}
                        </span>
                        <span className="rounded-md bg-teal-50 px-1.5 py-0.5 text-[10px] font-bold text-teal-700 dark:bg-teal-950/70 dark:text-teal-300">
                          Tab / Strip / Pack
                        </span>
                      </div>
                    )}

                    <div className="mt-2.5">
                      <MedicineBadges medicine={med} compact />
                    </div>

                    <div className="mt-3 flex w-full items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-xs font-semibold text-slate-500 dark:border-slate-800 dark:text-slate-400">
                      <span className="truncate">
                        Batch: {med.batch_number} • Exp: {formatDate(med.expiry_date)}
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-2.5 py-0.5 font-extrabold ${
                          expired
                            ? 'bg-red-600 text-white'
                            : qtyInCart > 0
                              ? 'bg-teal-700 text-white dark:bg-teal-600'
                              : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200'
                        }`}
                      >
                        {expired
                          ? 'BLOCKED'
                          : outOfStock
                            ? 'OUT OF STOCK'
                            : qtyInCart > 0
                              ? `${qtyInCart} in cart`
                              : bulkConfig
                                ? `${med.stock_quantity} tabs`
                                : `Stock: ${med.stock_quantity}`}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Cart & Checkout */}
        <div
          className={`lg:col-span-5 xl:col-span-4 ${
            mobileTab === 'browse' ? 'hidden lg:block' : 'block'
          }`}
        >
          {cartPanel}
        </div>
      </div>

      {/* Floating Mobile Cart Summary Bar */}
      {mobileTab === 'browse' && cart.length > 0 && (
        <div className="fixed inset-x-3 bottom-20 z-20 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileTab('cart')}
            className="flex min-h-14 w-full items-center justify-between rounded-2xl bg-teal-700 px-5 py-3 text-white shadow-xl shadow-teal-900/30 active:scale-[0.99] dark:bg-teal-600"
          >
            <span className="flex items-center gap-2 text-base font-extrabold">
              <ShoppingCart className="h-5 w-5" />
              View Cart ({totalItemsInCart})
            </span>
            <span className="text-lg font-extrabold">{formatGHS(cartTotal)}</span>
          </button>
        </div>
      )}

      {/* EXPIRED MEDICINE HARD-BLOCK WARNING MODAL */}
      {expiredWarningMed && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-4 backdrop-blur-xs"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="expired-alert-title"
        >
          <div className="w-full max-w-md rounded-3xl border-4 border-red-600 bg-white p-6 text-center shadow-2xl dark:bg-slate-900">
            <div className="mx-auto mb-4 flex h-20 w-20 items-center justify-center rounded-full bg-red-100 text-red-600 dark:bg-red-950/70 dark:text-red-400">
              <ShieldAlert className="h-12 w-12" />
            </div>
            <h2
              id="expired-alert-title"
              className="text-2xl font-extrabold text-red-700 dark:text-red-400"
            >
              Expired! Cannot sell
            </h2>
            <p className="mt-2 text-base font-bold text-slate-900 dark:text-slate-100">
              {expiredWarningMed.name}
              {expiredWarningMed.strength ? ` ${expiredWarningMed.strength}` : ''}
            </p>
            <div className="mt-4 space-y-1 rounded-2xl bg-red-50 p-4 text-sm font-semibold text-red-900 dark:bg-red-950/50 dark:text-red-200">
              <p>Batch Number: {expiredWarningMed.batch_number}</p>
              <p>Expired On: {formatDate(expiredWarningMed.expiry_date)}</p>
            </div>
            <p className="mt-3 text-sm text-slate-600 dark:text-slate-400">
              This medicine has been blocked to protect your patients. Please remove it from your shelf.
            </p>
            <button
              type="button"
              onClick={() => setExpiredWarningMed(null)}
              className="mt-5 flex min-h-14 w-full items-center justify-center rounded-2xl bg-red-600 px-6 text-lg font-extrabold text-white shadow-sm hover:bg-red-700"
            >
              OK, Understand
            </button>
          </div>
        </div>
      )}

      {/* PRESCRIPTION POPUP (Before Checkout when any item requires Rx) */}
      {showRxModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rx-modal-title"
        >
          <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl dark:border dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-sky-100 text-sky-700 dark:bg-sky-950/70 dark:text-sky-300">
                  <FileText className="h-6 w-6" />
                </div>
                <div>
                  <h2
                    id="rx-modal-title"
                    className="text-xl font-extrabold text-slate-900 dark:text-slate-100"
                  >
                    Prescription Details
                  </h2>
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Required before selling prescription medicine
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowRxModal(false)}
                className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                aria-label="Cancel"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 rounded-2xl border border-sky-200 bg-sky-50 p-3 text-xs font-bold text-sky-900 dark:border-sky-800/70 dark:bg-sky-950/50 dark:text-sky-200">
              Prescription items:{' '}
              {cart
                .filter((i) => i.medicine.requires_prescription)
                .map((i) => i.medicine.name)
                .join(', ')}
            </div>

            {rxError && (
              <div className="mt-3 rounded-2xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
                {rxError}
              </div>
            )}

            <div className="mt-4 space-y-4">
              <div>
                <label
                  htmlFor="rx-patient-name"
                  className="mb-1.5 block text-sm font-bold text-slate-700 dark:text-slate-300"
                >
                  Patient Name *
                </label>
                <input
                  id="rx-patient-name"
                  type="text"
                  value={rxPatientName}
                  onChange={(e) => setRxPatientName(e.target.value)}
                  placeholder="Enter patient's full name"
                  className="h-13 w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                  autoFocus
                />
              </div>
              <div>
                <label
                  htmlFor="rx-doctor-name"
                  className="mb-1.5 block text-sm font-bold text-slate-700 dark:text-slate-300"
                >
                  Doctor Name *
                </label>
                <input
                  id="rx-doctor-name"
                  type="text"
                  value={rxDoctorName}
                  onChange={(e) => setRxDoctorName(e.target.value)}
                  placeholder="e.g. Dr. Kwame Mensah"
                  className="h-13 w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                />
              </div>
            </div>

            <div className="mt-6 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setShowRxModal(false)}
                className="min-h-13 rounded-2xl border border-slate-300 bg-white px-4 text-base font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleConfirmRx}
                className="flex min-h-13 items-center justify-center gap-2 rounded-2xl bg-teal-700 px-4 text-base font-extrabold text-white shadow-sm hover:bg-teal-800 disabled:opacity-60 dark:bg-teal-600 dark:hover:bg-teal-500"
              >
                {submitting && <Loader2 className="h-5 w-5 animate-spin" />}
                Confirm &amp; Sell
              </button>
            </div>
          </div>
        </div>
      )}

      {/* BREAK BULK UNIT SELECTOR MODAL */}
      {unitModalTarget && (
        <SellUnitModal
          medicine={unitModalTarget.medicine}
          config={unitModalTarget.config}
          availableTablets={Math.max(
            0,
            unitModalTarget.medicine.stock_quantity -
              getTabletsUsedInCart(unitModalTarget.medicine.id)
          )}
          onClose={() => setUnitModalTarget(null)}
          onAdd={(option, qty) =>
            handleConfirmSellUnit(unitModalTarget.medicine, option, qty)
          }
        />
      )}

      {/* RECEIPT MODAL AFTER CHECKOUT */}
      {completedSale && (
        <ReceiptModal
          sale={completedSale}
          profile={profile}
          patients={patients}
          onClose={() => setCompletedSale(null)}
          onSaleVoided={async (updated) => {
            setCompletedSale(updated);
            setLowStockAfterSale([]);
            await onSaleCompleted(updated);
          }}
          title="Sale Complete!"
        />
      )}
    </div>
  );
}
