import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Search,
  Check,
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
  Phone,
  User,
  UserPlus,
} from 'lucide-react';
import { MedicineBadges } from '../components/MedicineBadges';
import { PosCartItemRow } from '../components/PosCartItemRow';
import { ReceiptModal } from '../components/ReceiptModal';
import { SellUnitModal } from '../components/SellUnitModal';
import { useNotifications } from '../context/NotificationContext';
import {
  formatShortGHS,
  formatTabletsPerStrip,
  getBreakBulkConfigForMedicine,
  type BreakBulkConfig,
  type BreakBulkSellOption,
} from '../lib/breakBulk';
import {
  formatDate,
  formatGHS,
  getExpiryStatus,
  isLowStock,
} from '../lib/format';
import {
  roundCurrency,
  validateCheckoutPayment,
} from '../lib/checkoutPayment';
import {
  addStandardMedicineToCart,
  getCartKey,
  getCartQuantityByMedicineId,
  getTabletsUsedForMedicine,
  removeCartItemByKey,
  updateCartQuantityByKey,
} from '../lib/posCart';
import {
  addPatient,
  completeSale,
  createMovementIdempotencyKey,
} from '../lib/store';
import {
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

const PRIMARY_PAYMENT_METHODS: PaymentMethod[] = [
  'Cash',
  'MTN MoMo',
  'Telecel Cash',
];
const SECONDARY_PAYMENT_METHODS: PaymentMethod[] = ['Card', 'Credit'];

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
  const [amountPaid, setAmountPaid] = useState<string>('');
  const [amountTouched, setAmountTouched] = useState<boolean>(false);
  const checkoutIdemKeyRef = useRef<string | null>(null);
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

  const getTabletsUsedInCart = useCallback(
    (medicineId: string, cartItems: CartItem[] = cart) =>
      getTabletsUsedForMedicine(cartItems, medicineId),
    [cart]
  );

  const cartQtyByMedicineId = useMemo(
    () => getCartQuantityByMedicineId(cart),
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
      roundCurrency(
        cart.reduce(
          (sum, item) =>
            sum + roundCurrency((item.unit_price ?? item.medicine.selling_price) * item.quantity),
          0
        )
      ),
    [cart]
  );

  // Sync default amount paid when cart total or payment method changes (unless manually edited)
  useEffect(() => {
    if (cart.length === 0) {
      setAmountPaid('');
      setAmountTouched(false);
      return;
    }
    if (!amountTouched) {
      setAmountPaid(paymentMethod === 'Credit' ? '0.00' : cartTotal.toFixed(2));
    }
  }, [cart.length, cartTotal, paymentMethod, amountTouched]);

  // Reset sale idempotency key whenever the sale payload inputs change
  useEffect(() => {
    checkoutIdemKeyRef.current = null;
  }, [cart, paymentMethod, selectedPatientId, isAddingNewCustomer, newCustomerName, amountPaid]);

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
      const bulkConfig = getBreakBulkConfigForMedicine(med);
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
        const result = addStandardMedicineToCart(prev, med);
        if (result.error) {
          setErrorMsg(result.error);
        }
        return result.nextCart;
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
      const result = updateCartQuantityByKey(prev, cartKey, delta);
      if (result.error) {
        setErrorMsg(result.error);
      }
      return result.nextCart;
    });
  };

  const handleRemoveItem = (cartKey: string) => {
    setCart((prev) => removeCartItemByKey(prev, cartKey));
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

      const hasCreditCustomer = Boolean(
        resolvedPatient || (isAddingNewCustomer && typedNewName)
      );
      const paymentCheck = validateCheckoutPayment({
        totalPayable: cartTotal,
        paymentMethod,
        amountPaid,
        hasCustomer: hasCreditCustomer,
      });
      if (!paymentCheck.valid || paymentCheck.normalizedAmountPaid === null) {
        if (showRxModal) {
          setRxError(paymentCheck.errorMessage);
        } else {
          setErrorMsg(paymentCheck.errorMessage);
        }
        return;
      }

      if (!checkoutIdemKeyRef.current) {
        checkoutIdemKeyRef.current = createMovementIdempotencyKey('sale');
      }

      const sale = await completeSale({
        cart,
        patientId: resolvedPatient?.id ?? null,
        patientName: resolvedPatientName,
        doctorName: doctorNameOverride?.trim() ?? '',
        paymentMethod,
        amountPaid: paymentCheck.normalizedAmountPaid,
        idempotencyKey: checkoutIdemKeyRef.current,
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
      checkoutIdemKeyRef.current = null;
      setPaymentMethod('Cash');
      setAmountPaid('');
      setAmountTouched(false);
      setMobileTab('browse');
      setLowStockAfterSale(newlyLow);
      setCompletedSale(sale);
      await onSaleCompleted(sale);
      const creditOutstanding = sale.is_credit
        ? roundCurrency(Math.max(0, sale.total_amount - sale.credit_paid))
        : 0;
      notify.success(
        'Sale completed successfully!',
        sale.is_credit
          ? `Receipt ${sale.receipt_number} • Paid ${formatGHS(sale.credit_paid)}, Outstanding ${formatGHS(creditOutstanding)}.`
          : `Receipt ${sale.receipt_number} • ${formatGHS(sale.total_amount)} (${sale.payment_method}).`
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

    if (!paymentValidation.valid) {
      setErrorMsg(paymentValidation.errorMessage);
      return;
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

  const needsCreditCustomer =
    paymentMethod === 'Credit' &&
    !selectedPatient &&
    !(isAddingNewCustomer && newCustomerName.trim().length > 0);
  const cartEmpty = cart.length === 0;
  const paymentValidation = useMemo(
    () =>
      validateCheckoutPayment({
        totalPayable: cartTotal,
        paymentMethod,
        amountPaid,
        hasCustomer: !needsCreditCustomer,
      }),
    [cartTotal, paymentMethod, amountPaid, needsCreditCustomer]
  );
  const checkoutDisabled =
    cartEmpty || submitting || !paymentValidation.valid || needsCreditCustomer;

  const handleSelectPaymentMethod = (nextMethod: PaymentMethod) => {
    setPaymentMethod(nextMethod);
    setAmountTouched(false);
    setErrorMsg('');
    if (cart.length > 0) {
      setAmountPaid(nextMethod === 'Credit' ? '0.00' : cartTotal.toFixed(2));
    }
    if (nextMethod === 'Credit' && patients.length === 0 && !selectedPatientId) {
      setIsAddingNewCustomer(true);
    }
  };

  const cartPanel = (
    <div
      data-testid="pos-cart-panel"
      className="pos-cart-panel-desktop flex flex-col rounded-2xl border border-slate-200/90 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:sticky lg:top-3 lg:overflow-hidden"
    >
      {/* Compact Cart Header */}
      <div className="flex shrink-0 items-center justify-between rounded-t-2xl border-b border-slate-100 px-3 py-2 dark:border-slate-800">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-teal-50 text-teal-700 ring-1 ring-teal-100 dark:bg-teal-950/70 dark:text-teal-300 dark:ring-teal-800/70">
            <ShoppingCart className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h2 className="text-sm font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
                Current Sale
              </h2>
              {!cartEmpty ? (
                <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[10.5px] font-extrabold text-teal-800 ring-1 ring-teal-200/70 dark:bg-teal-950/70 dark:text-teal-300 dark:ring-teal-800/70">
                  {cart.length} {cart.length === 1 ? 'line' : 'lines'} · {totalItemsInCart} {totalItemsInCart === 1 ? 'unit' : 'units'}
                </span>
              ) : (
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  0 items
                </span>
              )}
            </div>
          </div>
        </div>
        {!cartEmpty && (
          <button
            type="button"
            onClick={() => {
              setCart([]);
              setAmountPaid('');
              setAmountTouched(false);
              setErrorMsg('');
            }}
            className="min-h-7 shrink-0 rounded-lg px-2 text-xs font-bold text-red-600 transition hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/50"
          >
            Clear
          </button>
        )}
      </div>

      {/* Independently Scrollable Compact Cart Items (min-h-0 flex-1 prevents clipping pinned summary) */}
      <div
        data-testid="pos-cart-list"
        className="min-h-0 flex-1 space-y-1.5 overflow-y-auto overscroll-contain scroll-pb-2 px-2.5 py-2"
      >
        {cartEmpty ? (
          <div className="flex h-full min-h-[120px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-5 text-center dark:border-slate-700/80 dark:bg-slate-800/40">
            <div className="mb-1.5 flex h-9 w-9 items-center justify-center rounded-xl bg-white text-slate-300 shadow-2xs ring-1 ring-slate-200/70 dark:bg-slate-900 dark:text-slate-600 dark:ring-slate-700">
              <ShoppingCart className="h-4.5 w-4.5" />
            </div>
            <p className="text-sm font-extrabold text-slate-700 dark:text-slate-200">
              Cart is empty
            </p>
            <p className="mt-0.5 text-xs font-medium text-slate-500 dark:text-slate-400">
              Tap a medicine to add it to this sale
            </p>
          </div>
        ) : (
          cart.map((item) => {
            const cartKey = getCartKey(item);
            return (
              <PosCartItemRow
                key={cartKey}
                item={item}
                cartKey={cartKey}
                onUpdateQty={handleUpdateQty}
                onRemove={handleRemoveItem}
                onDosageChange={handleDosageChange}
              />
            );
          })
        )}
      </div>

      {/* Streamlined Checkout Controls */}
      <div
        data-testid="pos-checkout-controls"
        className={`shrink-0 space-y-1.5 border-t border-slate-200/80 bg-slate-50/75 px-3 py-2 transition-opacity dark:border-slate-800 dark:bg-slate-950/50 lg:max-h-[44%] lg:overflow-y-auto ${
          cartEmpty ? 'opacity-70' : 'opacity-100'
        }`}
      >
        {errorMsg && (
          <div className="flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11.5px] font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {cartHasRx && (
          <div className="flex items-center gap-1.5 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-bold text-sky-800 dark:border-sky-800/70 dark:bg-sky-950/50 dark:text-sky-300">
            <FileText className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
            Rx item — Patient &amp; Doctor name required at checkout.
          </div>
        )}

        {/* Customer / Patient Selector */}
        <div>
          <div className="mb-0.5 flex items-center justify-between gap-2">
            <label
              htmlFor={isAddingNewCustomer ? 'pos-new-customer-name' : 'pos-patient'}
              className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"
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
                  className="text-[10.5px] font-bold text-teal-700 hover:underline dark:text-teal-300"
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
                className="inline-flex items-center gap-1 text-[10.5px] font-extrabold text-teal-700 hover:underline dark:text-teal-300"
              >
                <UserPlus className="h-3 w-3" />
                New customer
              </button>
            )}
          </div>

          {isAddingNewCustomer ? (
            <div
              className={`space-y-1 rounded-xl border p-1.5 transition ${
                needsCreditCustomer
                  ? 'border-2 border-violet-300 bg-violet-50/60 dark:border-violet-600/80 dark:bg-violet-950/35'
                  : 'border-teal-200 bg-teal-50/50 dark:border-teal-800/70 dark:bg-teal-950/30'
              }`}
            >
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                <div className="relative">
                  <User className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
                  <input
                    id="pos-new-customer-name"
                    type="text"
                    value={newCustomerName}
                    onChange={(e) => {
                      setNewCustomerName(e.target.value);
                      if (errorMsg) setErrorMsg('');
                    }}
                    placeholder="Full name *"
                    className="h-8.5 w-full rounded-lg border border-slate-200 bg-white pl-8 pr-2 text-xs font-semibold text-slate-900 outline-none transition placeholder:font-normal placeholder:text-slate-400 focus:border-teal-600 focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:ring-teal-900"
                    autoFocus={paymentMethod === 'Credit'}
                  />
                </div>

                <div className="relative">
                  <Phone className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
                  <input
                    id="pos-new-customer-phone"
                    type="tel"
                    value={newCustomerPhone}
                    onChange={(e) => setNewCustomerPhone(e.target.value)}
                    placeholder="Phone (optional)"
                    aria-label="New customer phone number (optional)"
                    className="h-8.5 w-full rounded-lg border border-slate-200 bg-white pl-8 pr-2 text-xs font-semibold text-slate-900 outline-none transition placeholder:font-normal placeholder:text-slate-400 focus:border-teal-600 focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:ring-teal-900"
                  />
                </div>
              </div>

              <p className="px-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                {paymentMethod === 'Credit'
                  ? 'First-time credit customer — saved automatically to track payment.'
                  : 'New customer will be saved automatically with this sale.'}
              </p>
            </div>
          ) : (
            <>
              <div className="relative">
                <User
                  className={`pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 ${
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
                  className={`h-8.5 w-full rounded-lg bg-white pl-8 pr-2.5 text-xs font-semibold text-slate-900 outline-none transition dark:bg-slate-900 dark:text-slate-100 dark:focus:bg-slate-900 ${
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
                <p className="mt-0.5 text-[10.5px] font-bold text-orange-700 dark:text-orange-400">
                  Pick a customer above or tap <span className="underline">New customer</span>.
                </p>
              )}
              {selectedPatient && selectedPatient.amount_owed > 0 && (
                <p className="mt-0.5 inline-flex items-center gap-1 rounded bg-orange-50 px-1.5 py-0.5 text-[10.5px] font-bold text-orange-800 ring-1 ring-orange-200/70 dark:bg-orange-950/50 dark:text-orange-300 dark:ring-orange-800/70">
                  Currently owes {formatGHS(selectedPatient.amount_owed)}
                </p>
              )}
            </>
          )}
        </div>

        {/* Compact 2-Row Color-Coded Payment Methods */}
        <div>
          <p className="mb-0.5 text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Payment Method
          </p>
          <div className="grid grid-cols-3 gap-1">
            {PRIMARY_PAYMENT_METHODS.map((method) => {
              const Icon = getPaymentIcon(method);
              const active = paymentMethod === method;
              return (
                <button
                  key={method}
                  type="button"
                  onClick={() => handleSelectPaymentMethod(method)}
                  className={`flex min-h-8 items-center justify-center gap-1 rounded-lg border px-1.5 py-1 text-[11.5px] font-extrabold transition active:scale-[0.98] ${getPaymentButtonClass(
                    method,
                    active
                  )}`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{method}</span>
                </button>
              );
            })}
          </div>
          <div className="mt-1 grid grid-cols-2 gap-1">
            {SECONDARY_PAYMENT_METHODS.map((method) => {
              const Icon = getPaymentIcon(method);
              const active = paymentMethod === method;
              return (
                <button
                  key={method}
                  type="button"
                  onClick={() => handleSelectPaymentMethod(method)}
                  className={`flex min-h-8 items-center justify-center gap-1 rounded-lg border px-2 py-1 text-[11.5px] font-extrabold transition active:scale-[0.98] ${getPaymentButtonClass(
                    method,
                    active
                  )}`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    {method === 'Credit' ? 'Credit (Pay Later)' : method}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Compact Inline Amount Paid & Validation Panel (All Payment Methods) */}
        {!cartEmpty && (
          <div className="space-y-1 rounded-xl border border-slate-200/90 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center gap-1.5">
              <label
                htmlFor="pos-amount-paid"
                className="shrink-0 text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"
              >
                {paymentMethod === 'Credit' ? 'Initial (GH₵)' : 'Paid (GH₵)'}
              </label>
              <input
                id="pos-amount-paid"
                type="number"
                min="0"
                step="0.01"
                value={amountPaid}
                onChange={(e) => {
                  setAmountTouched(true);
                  setAmountPaid(e.target.value);
                  if (errorMsg) setErrorMsg('');
                }}
                placeholder={paymentMethod === 'Credit' ? '0.00' : cartTotal.toFixed(2)}
                aria-invalid={!paymentValidation.valid}
                className={`h-8.5 min-w-0 flex-1 rounded-lg border bg-slate-50 px-2.5 text-sm font-extrabold text-slate-900 tabular-nums outline-none transition focus:bg-white dark:bg-slate-800 dark:text-slate-100 dark:focus:bg-slate-800 ${
                  paymentValidation.valid
                    ? 'border-slate-200 focus:border-teal-600 focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:focus:border-teal-500 dark:focus:ring-teal-900'
                    : 'border-red-400 focus:border-red-500 focus:ring-2 focus:ring-red-200 dark:border-red-500/80 dark:focus:border-red-400 dark:focus:ring-red-950'
                }`}
              />
              {paymentMethod === 'Credit' ? (
                <div className="flex shrink-0 gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setAmountTouched(true);
                      setAmountPaid('0.00');
                      setErrorMsg('');
                    }}
                    className="min-h-8.5 rounded-lg bg-slate-100 px-2 text-[11px] font-bold text-slate-700 transition hover:bg-violet-50 hover:text-violet-800 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-violet-950/60 dark:hover:text-violet-300"
                  >
                    GH₵ 0
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAmountTouched(true);
                      setAmountPaid(cartTotal.toFixed(2));
                      setErrorMsg('');
                    }}
                    className="min-h-8.5 rounded-lg bg-slate-100 px-2 text-[11px] font-bold text-slate-700 transition hover:bg-teal-50 hover:text-teal-800 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-teal-950/60 dark:hover:text-teal-300"
                  >
                    Full
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setAmountTouched(false);
                    setAmountPaid(cartTotal.toFixed(2));
                    setErrorMsg('');
                  }}
                  className="min-h-8.5 shrink-0 rounded-lg bg-teal-50 px-2.5 text-[11px] font-extrabold text-teal-800 ring-1 ring-teal-200/80 transition hover:bg-teal-100 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/70"
                >
                  Exact
                </button>
              )}
            </div>

            {paymentMethod === 'Credit' && paymentValidation.valid && (
              <div
                className={`flex items-center justify-between rounded-lg px-2 py-1 text-[11px] font-extrabold tabular-nums ${
                  paymentValidation.outstandingBalance > 0
                    ? 'bg-violet-50 text-violet-900 ring-1 ring-violet-200/80 dark:bg-violet-950/50 dark:text-violet-200 dark:ring-violet-800/70'
                    : 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200/80 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-800/70'
                }`}
              >
                <span>Outstanding Balance</span>
                <span>{formatGHS(paymentValidation.outstandingBalance)}</span>
              </div>
            )}

            {!paymentValidation.valid && paymentValidation.errorMessage && (
              <p
                role="alert"
                className="rounded-lg border border-red-200 bg-red-50 px-2 py-1 text-[11px] font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300"
              >
                {paymentValidation.errorMessage}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Pinned Payment Summary & Checkout Action (Always Visible, Never Clipped) */}
      <div
        data-testid="pos-sticky-summary"
        className="sticky bottom-16 z-10 shrink-0 space-y-1.5 rounded-b-2xl border-t border-slate-200/90 bg-white/95 px-3 py-2 backdrop-blur-sm dark:border-slate-800 dark:bg-slate-900/95 lg:static"
      >
        <div className="rounded-xl bg-gradient-to-r from-teal-50/90 to-emerald-50/60 px-3 py-1.5 ring-1 ring-teal-100 dark:from-teal-950/50 dark:to-slate-900/60 dark:ring-teal-800/60">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[10.5px] font-bold uppercase tracking-wider text-teal-800 dark:text-teal-300">
                Total Payable
              </p>
              <p className="truncate text-[11px] font-semibold text-teal-700/90 tabular-nums dark:text-teal-300/80">
                {paymentMethod}
                {!cartEmpty && paymentValidation.normalizedAmountPaid !== null
                  ? ` · Paid ${formatGHS(paymentValidation.normalizedAmountPaid)}`
                  : ''}
                {!cartEmpty && paymentMethod === 'Credit'
                  ? ` · Bal ${formatGHS(paymentValidation.outstandingBalance)}`
                  : ''}
              </p>
            </div>
            <span className="shrink-0 text-lg font-extrabold tracking-tight text-slate-950 tabular-nums dark:text-slate-100 sm:text-xl">
              {formatGHS(cartTotal)}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={handleCheckoutClick}
          disabled={checkoutDisabled}
          className="flex min-h-10.5 w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-extrabold text-white shadow-md shadow-teal-700/20 transition hover:bg-teal-800 active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500 disabled:shadow-none dark:bg-teal-600 dark:hover:bg-teal-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-500"
        >
          {submitting ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <ShoppingCart className="h-4 w-4" />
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
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Search & Medicine Cards */}
        <div
          className={`min-w-0 space-y-4 lg:col-span-7 ${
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
                const qtyInCart = cartQtyByMedicineId.get(med.id) ?? 0;
                const inCart = qtyInCart > 0;
                const bulkConfig = getBreakBulkConfigForMedicine(med);

                return (
                  <button
                    key={med.id}
                    type="button"
                    data-testid="pos-medicine-card"
                    data-in-cart={inCart ? 'true' : 'false'}
                    aria-pressed={inCart}
                    onClick={() => handleAddToCart(med)}
                    className={`group flex flex-col rounded-3xl border-2 p-4 text-left transition active:scale-[0.98] ${
                      expired
                        ? 'border-red-300 bg-red-50/70 hover:border-red-500 dark:border-red-800/80 dark:bg-red-950/40 dark:hover:border-red-600'
                        : outOfStock && !inCart
                          ? 'border-slate-200 bg-slate-100 opacity-75 dark:border-slate-800 dark:bg-slate-900/60'
                          : inCart
                            ? 'border-teal-600 bg-teal-50/75 ring-1 ring-teal-500/25 shadow-sm hover:border-teal-700 dark:border-teal-400/80 dark:bg-teal-950/55 dark:ring-teal-400/25 dark:hover:border-teal-300'
                            : expiring
                              ? 'border-orange-300 bg-white shadow-sm hover:border-orange-500 dark:border-orange-700/80 dark:bg-slate-900 dark:hover:border-orange-500'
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
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <p
                          className={`text-lg font-extrabold tabular-nums ${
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
                        {inCart && (
                          <span
                            data-testid="pos-med-added-badge"
                            className="inline-flex items-center gap-1 rounded-full bg-teal-600/15 px-2 py-0.5 text-[11px] font-extrabold text-teal-800 ring-1 ring-teal-600/35 dark:bg-teal-500/20 dark:text-teal-200 dark:ring-teal-400/50"
                          >
                            <Check className="h-3 w-3 stroke-[2.75]" />
                            Added
                          </span>
                        )}
                      </div>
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

                    <div
                      className={`mt-3 flex w-full items-center justify-between gap-2 border-t pt-2.5 text-xs font-semibold ${
                        inCart
                          ? 'border-teal-200/80 text-slate-600 dark:border-teal-800/60 dark:text-slate-300'
                          : 'border-slate-100 text-slate-500 dark:border-slate-800 dark:text-slate-400'
                      }`}
                    >
                      <span className="truncate">
                        Batch: {med.batch_number} • Exp: {formatDate(med.expiry_date)}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {inCart && !expired && (
                          <span className="hidden text-[11px] font-semibold text-slate-500 tabular-nums dark:text-slate-400 sm:inline">
                            {bulkConfig
                              ? `${med.stock_quantity} tabs`
                              : `Stock: ${med.stock_quantity}`}
                          </span>
                        )}
                        <span
                          data-testid={inCart ? 'pos-med-cart-qty' : undefined}
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-extrabold tabular-nums ${
                            expired
                              ? 'bg-red-600 text-white'
                              : inCart
                                ? 'bg-teal-700 text-white dark:bg-teal-500/25 dark:text-teal-200 dark:ring-1 dark:ring-teal-400/50'
                                : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200'
                          }`}
                        >
                          {expired
                            ? 'BLOCKED'
                            : outOfStock && !inCart
                              ? 'OUT OF STOCK'
                              : inCart
                                ? `${qtyInCart} in cart`
                                : bulkConfig
                                  ? `${med.stock_quantity} tabs`
                                  : `Stock: ${med.stock_quantity}`}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Cart & Checkout */}
        <div
          className={`min-w-0 lg:col-span-5 ${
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
