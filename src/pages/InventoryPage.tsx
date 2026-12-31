import { Fragment, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Plus,
  Search,
  Pencil,
  Trash2,
  X,
  Loader2,
  Pill,
  AlertTriangle,
  Clock,
  ShieldAlert,
  CheckCircle2,
  Package,
  LayoutGrid,
  List,
  RotateCcw,
  Calendar,
  Truck,
  ShoppingCart,
  MessageCircle,
  PackagePlus,
  History,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  Layers,
  Archive,
  ArchiveRestore,
} from 'lucide-react';
import { MedicineBadges } from '../components/MedicineBadges';
import { MedicineBatchesPanel } from '../components/MedicineBatchesPanel';
import { ReceiptModal } from '../components/ReceiptModal';
import { StockHistoryView } from '../components/StockHistoryView';
import { useNotifications } from '../context/NotificationContext';
import {
  formatShortGHS,
  formatTabletsPerStrip,
  getBreakBulkConfigForMedicine,
  getLegacyLocalBreakBulkConfig,
  removeBreakBulkConfig,
  roundMoney,
  roundUpToNearestHalf,
  validateBreakBulkInputs,
  type BreakBulkConfig,
} from '../lib/breakBulk';
import {
  buildSupplierRestockWhatsAppText,
  buildWhatsAppUrl,
  formatDate,
  formatGHS,
  getExpiryStatus,
  isLowStock,
} from '../lib/format';
import {
  canAttemptPermanentDelete,
  classifyBatchFoundationError,
  getPermanentDeleteBlockedMessage,
  shouldLockBatchFields,
  type BatchFoundationStatus,
} from '../lib/batchFoundation';
import {
  addBreakBulkMedicine,
  addMedicine,
  adjustMedicineStock,
  archiveMedicine,
  BatchesNotMigratedError,
  checkMedicineDeleteEligibility,
  createMovementIdempotencyKey,
  deleteMedicine,
  loadMedicineBatches,
  loadSaleById,
  restoreMedicine,
  updateMedicine,
  updateMedicineWithBreakBulk,
} from '../lib/store';
import {
  MEDICINE_CATEGORIES,
  type Medicine,
  type MedicineBatch,
  type MedicineCategory,
  type Patient,
  type PharmacyProfile,
  type Sale,
  type StockMovementType,
  type Supplier,
} from '../types';

export type InventoryAlertFilter =
  | 'all'
  | 'expired'
  | 'expiring'
  | 'low-stock'
  | 'archived';

type AdjustModalType = Exclude<StockMovementType, 'sale' | 'sale_void' | 'initial_stock'>;

interface InventoryPageProps {
  profile: PharmacyProfile;
  medicines: Medicine[];
  suppliers: Supplier[];
  patients: Patient[];
  initialAlertFilter: InventoryAlertFilter;
  onAlertFilterChange: (filter: InventoryAlertFilter) => void;
  onSellMedicine: (medicine: Medicine) => void;
  onRefresh: () => Promise<void>;
}

interface MedicineFormState {
  name: string;
  generic_name: string;
  brand: string;
  category: MedicineCategory;
  strength: string;
  sell_by_tablet_strip: boolean;
  pack_price: string;
  pack_cost: string;
  tablets_in_pack: string;
  strips_in_pack: string;
  packs_in_stock: string;
  custom_strip_price: string;
  custom_tablet_price: string;
  selling_price: string;
  cost_price: string;
  stock_quantity: string;
  batch_number: string;
  expiry_date: string;
  supplier_id: string;
  supplier_name: string;
  requires_prescription: boolean;
}

const EMPTY_FORM: MedicineFormState = {
  name: '',
  generic_name: '',
  brand: '',
  category: 'Tablets',
  strength: '',
  sell_by_tablet_strip: false,
  pack_price: '',
  pack_cost: '',
  tablets_in_pack: '',
  strips_in_pack: '',
  packs_in_stock: '',
  custom_strip_price: '',
  custom_tablet_price: '',
  selling_price: '',
  cost_price: '',
  stock_quantity: '',
  batch_number: '',
  expiry_date: '',
  supplier_id: '',
  supplier_name: '',
  requires_prescription: false,
};

export function InventoryPage({
  profile,
  medicines,
  suppliers,
  patients,
  initialAlertFilter,
  onAlertFilterChange,
  onSellMedicine,
  onRefresh,
}: InventoryPageProps) {
  const notify = useNotifications();
  const [activeTab, setActiveTab] = useState<'medicines' | 'history'>('medicines');
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);
  const [receiptSale, setReceiptSale] = useState<Sale | null>(null);
  const [receiptLoadError, setReceiptLoadError] = useState('');

  // Multi-batch viewer state (V2.03.01 read-only)
  const [allBatches, setAllBatches] = useState<MedicineBatch[]>([]);
  const [batchStatus, setBatchStatus] = useState<BatchFoundationStatus>('unknown');
  const [batchesLoading, setBatchesLoading] = useState(true);
  const [batchesError, setBatchesError] = useState('');
  const [batchesRetryTick, setBatchesRetryTick] = useState(0);
  const batchesFallback = batchStatus === 'missing';
  const [expandedBatchIds, setExpandedBatchIds] = useState<Set<string>>(() => new Set());
  const retryLoadBatches = () => setBatchesRetryTick((t) => t + 1);

  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('All');
  const [alertFilter, setAlertFilter] = useState<InventoryAlertFilter>(initialAlertFilter);
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');

  const [formOpen, setFormOpen] = useState(false);
  const [editingMed, setEditingMed] = useState<Medicine | null>(null);
  const [addMedIdemKey, setAddMedIdemKey] = useState('');
  const [form, setForm] = useState<MedicineFormState>(EMPTY_FORM);
  const [looseTablets, setLooseTablets] = useState(0);
  const [showCustomPrices, setShowCustomPrices] = useState(false);
  const [legacyLocalBreakBulkNotice, setLegacyLocalBreakBulkNotice] = useState(false);
  const [initialPackCost, setInitialPackCost] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  const [deletingMed, setDeletingMed] = useState<Medicine | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [archiveReason, setArchiveReason] = useState('');
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [deleteCheck, setDeleteCheck] = useState<{
    loading: boolean;
    allowed: boolean;
    reason: string;
  }>({ loading: false, allowed: false, reason: '' });

  // Quick Restock modal state
  const [restockMed, setRestockMed] = useState<Medicine | null>(null);
  const [restockQty, setRestockQty] = useState('');
  const [restockBatch, setRestockBatch] = useState('');
  const [restockExpiry, setRestockExpiry] = useState('');
  const [restockIdemKey, setRestockIdemKey] = useState('');
  const [restockSaving, setRestockSaving] = useState(false);
  const [restockError, setRestockError] = useState('');

  // Adjust Stock modal state (manual adjustment, damaged, expired, customer return)
  const [adjustMed, setAdjustMed] = useState<Medicine | null>(null);
  const [adjustType, setAdjustType] = useState<AdjustModalType>('manual_adjustment');
  const [adjustDirection, setAdjustDirection] = useState<'add' | 'remove'>('remove');
  const [adjustQty, setAdjustQty] = useState('');
  const [adjustReason, setAdjustReason] = useState('');
  const [adjustNotes, setAdjustNotes] = useState('');
  const [adjustIdemKey, setAdjustIdemKey] = useState('');
  const [adjustSaving, setAdjustSaving] = useState(false);
  const [adjustError, setAdjustError] = useState('');

  useEffect(() => {
    if (!formOpen && !deletingMed && !restockMed && !adjustMed) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (adjustMed && !adjustSaving) setAdjustMed(null);
        else if (restockMed && !restockSaving) setRestockMed(null);
        else if (deletingMed && !deleting && !archiving) setDeletingMed(null);
        else if (formOpen && !saving) setFormOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [formOpen, deletingMed, restockMed, adjustMed, saving, deleting, archiving, restockSaving, adjustSaving]);

  useEffect(() => {
    let active = true;
    setBatchesLoading(true);
    setBatchesError('');
    loadMedicineBatches()
      .then((rows) => {
        if (!active) return;
        setAllBatches(rows);
        setBatchStatus('detected');
        setBatchesError('');
        setBatchesLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof BatchesNotMigratedError) {
          setBatchStatus('missing');
          setBatchesError('');
        } else {
          const message =
            err instanceof Error && err.message.trim()
              ? err.message
              : 'Unable to load batch records.';
          const classified = classifyBatchFoundationError({ message });
          if (classified === 'missing') {
            setBatchStatus('missing');
            setBatchesError('');
          } else {
            setBatchStatus('unknown');
            setBatchesError(message);
          }
        }
        setAllBatches([]);
        setBatchesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [medicines, historyRefreshKey, batchesRetryTick]);

  useEffect(() => {
    if (!deletingMed) {
      setDeleteCheck({ loading: false, allowed: false, reason: '' });
      return;
    }
    if (!canAttemptPermanentDelete(batchStatus, deletingMed.stock_quantity)) {
      setDeleteCheck({
        loading: false,
        allowed: false,
        reason: getPermanentDeleteBlockedMessage(
          batchStatus,
          deletingMed.stock_quantity
        ),
      });
      return;
    }
    let active = true;
    setDeleteCheck({ loading: true, allowed: false, reason: '' });
    checkMedicineDeleteEligibility(deletingMed.id)
      .then((res) => {
        if (!active) return;
        setDeleteCheck({
          loading: false,
          allowed: res.allowed,
          reason: res.reason,
        });
      })
      .catch((err) => {
        if (!active) return;
        setDeleteCheck({
          loading: false,
          allowed: false,
          reason:
            err instanceof Error
              ? err.message
              : 'Could not verify medicine history before deletion.',
        });
      });
    return () => {
      active = false;
    };
  }, [deletingMed, batchStatus]);

  const batchesByMedicineId = useMemo(() => {
    const map = new Map<string, MedicineBatch[]>();
    for (const batch of allBatches) {
      const list = map.get(batch.medicine_id) ?? [];
      list.push(batch);
      map.set(batch.medicine_id, list);
    }
    return map;
  }, [allBatches]);

  const getBatchesForMedicine = (med: Medicine): MedicineBatch[] => {
    if (!batchesFallback) {
      return batchesByMedicineId.get(med.id) ?? [];
    }
    return [
      {
        id: `fallback-${med.id}`,
        user_id: '',
        medicine_id: med.id,
        batch_number: med.batch_number || 'OPENING-BATCH',
        expiry_date: med.expiry_date,
        quantity_received: med.stock_quantity,
        quantity_remaining: med.stock_quantity,
        unit_cost: med.cost_price,
        selling_price: med.selling_price,
        supplier_id: med.supplier_id,
        supplier_name: med.supplier_name,
        is_opening_balance: true,
        created_at: med.created_at,
        updated_at: med.updated_at,
      },
    ];
  };

  const toggleExpandBatches = (medicineId: string) => {
    setExpandedBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(medicineId)) next.delete(medicineId);
      else next.add(medicineId);
      return next;
    });
  };

  const formatStockDisplay = (med: Medicine, bulkConfig: BreakBulkConfig | null) => {
    if (!bulkConfig) return String(med.stock_quantity);
    const fullPacks = Math.floor(med.stock_quantity / bulkConfig.tabletsInPack);
    const rem = med.stock_quantity % bulkConfig.tabletsInPack;
    if (fullPacks === 0) return `${med.stock_quantity} tabs`;
    return rem > 0
      ? `${med.stock_quantity} tabs (${fullPacks}p + ${rem})`
      : `${med.stock_quantity} tabs (${fullPacks}p)`;
  };

  const hasActiveFilters =
    search.trim() !== '' || categoryFilter !== 'All' || alertFilter !== 'all';

  const clearAllFilters = () => {
    setSearch('');
    setCategoryFilter('All');
    setFilter('all');
  };

  const setFilter = (next: InventoryAlertFilter) => {
    setAlertFilter(next);
    onAlertFilterChange(next);
  };

  const activeMedicines = useMemo(
    () => medicines.filter((m) => !m.is_archived),
    [medicines]
  );

  const counts = useMemo(() => {
    return {
      active: activeMedicines.length,
      archived: medicines.length - activeMedicines.length,
      expired: activeMedicines.filter((m) => getExpiryStatus(m.expiry_date) === 'expired').length,
      expiring: activeMedicines.filter((m) => getExpiryStatus(m.expiry_date) === 'expiring').length,
      lowStock: activeMedicines.filter((m) => isLowStock(m.stock_quantity)).length,
      outOfStock: activeMedicines.filter((m) => m.stock_quantity <= 0).length,
    };
  }, [activeMedicines, medicines.length]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return medicines.filter((med) => {
      if (alertFilter === 'archived') {
        if (!med.is_archived) return false;
      } else if (med.is_archived) {
        return false;
      }
      if (categoryFilter !== 'All' && med.category !== categoryFilter) {
        return false;
      }
      if (alertFilter === 'expired' && getExpiryStatus(med.expiry_date) !== 'expired') {
        return false;
      }
      if (alertFilter === 'expiring' && getExpiryStatus(med.expiry_date) !== 'expiring') {
        return false;
      }
      if (alertFilter === 'low-stock' && !isLowStock(med.stock_quantity)) {
        return false;
      }
      if (!q) return true;
      return (
        med.name.toLowerCase().includes(q) ||
        med.generic_name.toLowerCase().includes(q) ||
        med.brand.toLowerCase().includes(q) ||
        med.batch_number.toLowerCase().includes(q)
      );
    });
  }, [medicines, search, categoryFilter, alertFilter]);

  const openAddModal = () => {
    setEditingMed(null);
    setAddMedIdemKey(createMovementIdempotencyKey('create_med'));
    setForm(EMPTY_FORM);
    setLooseTablets(0);
    setShowCustomPrices(false);
    setLegacyLocalBreakBulkNotice(false);
    setInitialPackCost('');
    setFormError('');
    setFormOpen(true);
  };

  const openEditModal = (med: Medicine) => {
    const dbBulkCfg = getBreakBulkConfigForMedicine(med);
    const legacyBulkCfg = !dbBulkCfg && !med.break_bulk
      ? getLegacyLocalBreakBulkConfig(med.id)
      : null;
    const bulkCfg = dbBulkCfg ?? legacyBulkCfg;
    setEditingMed(med);
    setLegacyLocalBreakBulkNotice(Boolean(legacyBulkCfg));
    if (bulkCfg) {
      const autoStrip = roundUpToNearestHalf(
        (bulkCfg.packPrice / bulkCfg.stripsInPack) * 1.25
      );
      const autoTablet = roundUpToNearestHalf(
        (bulkCfg.packPrice / bulkCfg.tabletsInPack) * 1.5
      );
      const isCustomized =
        bulkCfg.stripPrice !== autoStrip || bulkCfg.tabletPrice !== autoTablet;
      const estimatedPacks = Math.floor(med.stock_quantity / bulkCfg.tabletsInPack);
      const remainder = med.stock_quantity % bulkCfg.tabletsInPack;
      const prefillPackCost = dbBulkCfg
        ? med.pack_cost !== null && med.pack_cost !== undefined
          ? Number(med.pack_cost).toFixed(2)
          : med.cost_price > 0
            ? roundMoney(med.cost_price * dbBulkCfg.tabletsInPack).toFixed(2)
            : ''
        : med.cost_price > 0
          ? String(med.cost_price)
          : '';

      setLooseTablets(remainder);
      setInitialPackCost(dbBulkCfg ? prefillPackCost : '');
      setForm({
        ...EMPTY_FORM,
        name: med.name,
        generic_name: med.generic_name,
        brand: med.brand,
        category: med.category,
        strength: med.strength,
        sell_by_tablet_strip: true,
        pack_price: String(bulkCfg.packPrice),
        pack_cost: prefillPackCost,
        tablets_in_pack: String(bulkCfg.tabletsInPack),
        strips_in_pack: String(bulkCfg.stripsInPack),
        packs_in_stock: String(estimatedPacks),
        custom_strip_price: isCustomized ? String(bulkCfg.stripPrice) : '',
        custom_tablet_price: isCustomized ? String(bulkCfg.tabletPrice) : '',
        selling_price: String(med.selling_price),
        cost_price: String(med.cost_price),
        stock_quantity: String(med.stock_quantity),
        batch_number: med.batch_number,
        expiry_date: med.expiry_date,
        supplier_id: med.supplier_id ?? '',
        supplier_name: med.supplier_name,
        requires_prescription: med.requires_prescription,
      });
      setShowCustomPrices(isCustomized);
    } else {
      setLooseTablets(0);
      setInitialPackCost('');
      setForm({
        ...EMPTY_FORM,
        name: med.name,
        generic_name: med.generic_name,
        brand: med.brand,
        category: med.category,
        strength: med.strength,
        selling_price: String(med.selling_price),
        cost_price: String(med.cost_price),
        stock_quantity: String(med.stock_quantity),
        batch_number: med.batch_number,
        expiry_date: med.expiry_date,
        supplier_id: med.supplier_id ?? '',
        supplier_name: med.supplier_name,
        requires_prescription: med.requires_prescription,
      });
      setShowCustomPrices(false);
    }
    setFormError('');
    setFormOpen(true);
  };

  const bulkCalc = useMemo(() => {
    const packPrice = Number(form.pack_price);
    const packCost = form.pack_cost.trim() === '' ? null : Number(form.pack_cost);
    const tabletsInPack = Number(form.tablets_in_pack);
    const stripsInPack = Number(form.strips_in_pack);
    const packsInStock = Number(form.packs_in_stock);

    const hasWholeCounts =
      Number.isInteger(tabletsInPack) &&
      tabletsInPack > 0 &&
      Number.isInteger(stripsInPack) &&
      stripsInPack > 0 &&
      stripsInPack <= tabletsInPack;

    const nonDivisibleRatio =
      hasWholeCounts && tabletsInPack % stripsInPack !== 0;

    const hasValidPack =
      Number.isFinite(packPrice) &&
      packPrice > 0 &&
      hasWholeCounts &&
      !nonDivisibleRatio;

    const tabletsPerStrip = hasValidPack ? tabletsInPack / stripsInPack : 0;
    const autoStripPrice = hasValidPack
      ? roundUpToNearestHalf((packPrice / stripsInPack) * 1.25)
      : 0;
    const autoTabletPrice = hasValidPack
      ? roundUpToNearestHalf((packPrice / tabletsInPack) * 1.5)
      : 0;
    const totalTablets =
      Number.isInteger(tabletsInPack) &&
      tabletsInPack > 0 &&
      Number.isFinite(packsInStock) &&
      packsInStock >= 0 &&
      form.packs_in_stock.trim() !== ''
        ? Math.round(packsInStock * tabletsInPack) + looseTablets
        : 0;

    const stripPrice =
      showCustomPrices && form.custom_strip_price.trim() !== ''
        ? Number(form.custom_strip_price)
        : autoStripPrice;
    const tabletPrice =
      showCustomPrices && form.custom_tablet_price.trim() !== ''
        ? Number(form.custom_tablet_price)
        : autoTabletPrice;
    const tabletCost =
      hasValidPack && packCost !== null && Number.isFinite(packCost) && packCost >= 0
        ? roundMoney(packCost / tabletsInPack)
        : null;

    return {
      hasValidPack,
      nonDivisibleRatio,
      tabletsPerStrip,
      autoStripPrice,
      autoTabletPrice,
      stripPrice: Number.isFinite(stripPrice) ? stripPrice : autoStripPrice,
      tabletPrice: Number.isFinite(tabletPrice) ? tabletPrice : autoTabletPrice,
      tabletCost,
      totalTablets,
      hasStock:
        Number.isInteger(tabletsInPack) &&
        tabletsInPack > 0 &&
        form.packs_in_stock.trim() !== '' &&
        Number.isFinite(packsInStock) &&
        packsInStock >= 0,
    };
  }, [
    form.pack_price,
    form.pack_cost,
    form.tablets_in_pack,
    form.strips_in_pack,
    form.packs_in_stock,
    form.custom_strip_price,
    form.custom_tablet_price,
    showCustomPrices,
    looseTablets,
  ]);

  const handleToggleBulk = (enabled: boolean) => {
    setFormError('');
    setShowCustomPrices(false);
    if (!enabled) {
      setLooseTablets(0);
      setLegacyLocalBreakBulkNotice(false);
    }
    setForm((prev) => ({
      ...prev,
      sell_by_tablet_strip: enabled,
      packs_in_stock:
        enabled &&
        prev.packs_in_stock.trim() === '' &&
        editingMed &&
        !editingMed.break_bulk
          ? String(Math.max(0, editingMed.stock_quantity))
          : prev.packs_in_stock,
      pack_cost:
        enabled &&
        prev.pack_cost.trim() === '' &&
        editingMed &&
        !editingMed.break_bulk &&
        editingMed.cost_price > 0
          ? String(editingMed.cost_price)
          : prev.pack_cost,
      custom_strip_price: '',
      custom_tablet_price: '',
    }));
  };

  const handleToggleCustomPrices = () => {
    if (!showCustomPrices) {
      setForm((prev) => ({
        ...prev,
        custom_strip_price: String(bulkCalc.autoStripPrice),
        custom_tablet_price: String(bulkCalc.autoTabletPrice),
      }));
      setShowCustomPrices(true);
    } else {
      setForm((prev) => ({
        ...prev,
        custom_strip_price: '',
        custom_tablet_price: '',
      }));
      setShowCustomPrices(false);
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setFormError('');

    if (!form.name.trim()) return setFormError('Medicine Name is required.');
    if (!form.generic_name.trim()) return setFormError('Generic Name is required.');
    if (!form.batch_number.trim()) return setFormError('Batch Number is required.');
    if (!form.expiry_date) return setFormError('Expiry Date is required.');

    let sellingPrice: number;
    let costPrice: number;
    let stockQty: number;
    let parsedPackCost: number | null = null;
    let validatedTabletsPerStrip = 0;

    if (form.sell_by_tablet_strip) {
      const packPrice = Number(form.pack_price);
      const tabletsInPack = Number(form.tablets_in_pack);
      const stripsInPack = Number(form.strips_in_pack);
      const packsInStock = Number(form.packs_in_stock);
      parsedPackCost = form.pack_cost.trim() === '' ? null : Number(form.pack_cost);

      const bulkValidation = validateBreakBulkInputs({
        packPrice,
        tabletsInPack,
        stripsInPack,
        stripPrice: bulkCalc.stripPrice,
        tabletPrice: bulkCalc.tabletPrice,
        packCost: parsedPackCost,
      });
      if (!bulkValidation.valid) {
        return setFormError(bulkValidation.error);
      }

      if (
        editingMed &&
        !editingMed.break_bulk &&
        editingMed.cost_price > 0 &&
        parsedPackCost === null
      ) {
        return setFormError(
          'Please confirm the Pack Cost Price (GH¢) before enabling Break-Bulk on a medicine with an existing cost price.'
        );
      }

      if (
        editingMed &&
        editingMed.break_bulk &&
        editingMed.units_per_pack &&
        editingMed.units_per_pack !== tabletsInPack &&
        editingMed.cost_price > 0 &&
        parsedPackCost === null
      ) {
        return setFormError(
          'Please re-confirm Pack Cost Price (GH¢) when changing Tablets in 1 Pack so per-tablet and batch costs remain accurate.'
        );
      }

      if (
        form.packs_in_stock.trim() === '' ||
        !Number.isInteger(packsInStock) ||
        packsInStock < 0
      ) {
        return setFormError('Please enter how many packs you have in stock.');
      }

      validatedTabletsPerStrip = bulkValidation.tabletsPerStrip;
      sellingPrice = bulkCalc.tabletPrice;
      costPrice =
        bulkValidation.tabletCost ??
        (editingMed && editingMed.break_bulk ? editingMed.cost_price : 0);
      stockQty = packsInStock * tabletsInPack + looseTablets;
    } else {
      // M3: Refuse disabling Break-Bulk while open tablet stock remains
      if (editingMed?.break_bulk && editingMed.stock_quantity > 0) {
        return setFormError(
          `Cannot disable Break-Bulk while ${editingMed.stock_quantity} tablet(s) remain in open stock. Sell or reconcile the remaining tablet stock to 0 first so pack/item pricing and batch costs are not silently reinterpreted.`
        );
      }

      sellingPrice = Number(form.selling_price);
      costPrice = form.cost_price.trim() === '' ? 0 : Number(form.cost_price);
      stockQty = Number(form.stock_quantity);

      if (!Number.isFinite(sellingPrice) || sellingPrice < 0) {
        return setFormError('Please enter a valid Selling Price.');
      }
      if (!Number.isFinite(costPrice) || costPrice < 0) {
        return setFormError('Please enter a valid Cost Price.');
      }
      if (!Number.isInteger(stockQty) || stockQty < 0) {
        return setFormError('Please enter a valid whole number for Stock Quantity.');
      }
    }

    const matchedSupplier = form.supplier_id
      ? suppliers.find((s) => s.id === form.supplier_id)
      : undefined;

    const lockBatchFields = shouldLockBatchFields(Boolean(editingMed), batchStatus);
    setSaving(true);
    try {
      const payload = {
        name: form.name,
        generic_name: form.generic_name,
        brand: form.brand,
        category: form.category,
        strength: form.strength,
        selling_price: sellingPrice,
        cost_price: costPrice,
        stock_quantity: stockQty,
        batch_number: form.batch_number,
        expiry_date: form.expiry_date,
        supplier_id: matchedSupplier ? matchedSupplier.id : null,
        supplier_name: matchedSupplier ? matchedSupplier.name : form.supplier_name,
        requires_prescription: form.requires_prescription,
      };

      let saved: Medicine;
      if (!editingMed) {
        if (form.sell_by_tablet_strip) {
          // H1: Single atomic RPC for new Break-Bulk medicine (zero half-created rows)
          saved = await addBreakBulkMedicine(
            {
              name: form.name,
              generic_name: form.generic_name,
              brand: form.brand,
              category: form.category,
              strength: form.strength,
              stock_quantity: stockQty,
              batch_number: form.batch_number,
              expiry_date: form.expiry_date,
              supplier_id: matchedSupplier ? matchedSupplier.id : null,
              supplier_name: matchedSupplier ? matchedSupplier.name : form.supplier_name,
              requires_prescription: form.requires_prescription,
              unitsPerPack: Number(form.tablets_in_pack),
              tabletsPerStrip: validatedTabletsPerStrip,
              packPrice: Number(form.pack_price),
              stripPrice: bulkCalc.stripPrice,
              tabletPrice: bulkCalc.tabletPrice,
              packCost: parsedPackCost,
            },
            addMedIdemKey || createMovementIdempotencyKey('create_med')
          );
          removeBreakBulkConfig(saved.id);
        } else {
          saved = await addMedicine(
            payload,
            addMedIdemKey || createMovementIdempotencyKey('create_med')
          );
          removeBreakBulkConfig(saved.id);
        }
      } else if (form.sell_by_tablet_strip || editingMed.break_bulk) {
        // Issue 1 + Issue 2: Single atomic RPC for ALL existing-medicine Break-Bulk
        // conversions, edits, and disabling (rolls back ALL changes on any error).
        const packSizeChanged = Boolean(
          editingMed.break_bulk &&
            editingMed.units_per_pack &&
            editingMed.units_per_pack !== Number(form.tablets_in_pack)
        );
        const packCostExplicitlyChanged =
          form.pack_cost.trim() !== initialPackCost.trim();
        const effectivePackCost =
          form.sell_by_tablet_strip &&
          (!editingMed.break_bulk || packSizeChanged || packCostExplicitlyChanged)
            ? parsedPackCost
            : null;

        const isInitialBreakBulkConversion = Boolean(
          !editingMed.break_bulk && form.sell_by_tablet_strip
        );
        // Always pass targetStockQuantity on initial Ordinary -> Break-Bulk conversion
        // even when numeric old stock === numeric new tablets (e.g. 30 packs vs 30 tablets)
        // so the server performs per-batch pack->tablet conversion AND any post-conversion
        // stock reconciliation atomically.
        const shouldSendTargetStock =
          isInitialBreakBulkConversion || stockQty !== editingMed.stock_quantity;

        saved = await updateMedicineWithBreakBulk({
          medicineId: editingMed.id,
          name: form.name,
          generic_name: form.generic_name,
          brand: form.brand,
          category: form.category,
          strength: form.strength,
          supplier_id: matchedSupplier ? matchedSupplier.id : null,
          supplier_name: matchedSupplier ? matchedSupplier.name : form.supplier_name,
          requires_prescription: form.requires_prescription,
          breakBulk: form.sell_by_tablet_strip,
          unitsPerPack: form.sell_by_tablet_strip ? Number(form.tablets_in_pack) : null,
          tabletsPerStrip: form.sell_by_tablet_strip ? validatedTabletsPerStrip : null,
          packPrice: form.sell_by_tablet_strip ? Number(form.pack_price) : null,
          stripPrice: form.sell_by_tablet_strip ? bulkCalc.stripPrice : null,
          tabletPrice: form.sell_by_tablet_strip ? bulkCalc.tabletPrice : null,
          packCost: effectivePackCost,
          ordinarySellingPrice: form.sell_by_tablet_strip ? null : sellingPrice,
          ordinaryCostPrice: form.sell_by_tablet_strip ? null : costPrice,
          targetStockQuantity: shouldSendTargetStock ? stockQty : null,
          stockAdjustmentReason: isInitialBreakBulkConversion
            ? 'Post-conversion stock reconciliation from Edit Medicine'
            : 'Updated from Edit Medicine',
          idempotencyKey: shouldSendTargetStock
            ? createMovementIdempotencyKey('edit_med')
            : null,
        });
        removeBreakBulkConfig(saved.id);
      } else {
        // Ordinary medicine editing (break_bulk = false -> false): completely preserved
        saved = await updateMedicine(
          editingMed.id,
          {
            ...payload,
            // Preserve current stock during metadata edit; record stock changes atomically below.
            stock_quantity: editingMed.stock_quantity,
          },
          { lockBatchFields }
        );

        if (stockQty !== editingMed.stock_quantity) {
          const delta = stockQty - editingMed.stock_quantity;
          await adjustMedicineStock({
            medicineId: editingMed.id,
            movementType: 'manual_adjustment',
            quantityChange: delta,
            reason: 'Updated from Edit Medicine',
            notes: `Changed from ${editingMed.stock_quantity} to ${stockQty}`,
            idempotencyKey: createMovementIdempotencyKey('edit_med'),
          });
        }
        removeBreakBulkConfig(saved.id);
      }

      const wasEditing = Boolean(editingMed);
      const stockChanged = Boolean(editingMed && stockQty !== editingMed.stock_quantity);

      setFormOpen(false);
      setLegacyLocalBreakBulkNotice(false);
      setAddMedIdemKey('');
      setHistoryRefreshKey((k) => k + 1);
      await onRefresh();

      if (wasEditing) {
        notify.success(
          'Medicine updated successfully!',
          stockChanged
            ? `${saved.name} details and stock (${stockQty}) updated.`
            : `${saved.name} details have been updated.`
        );
      } else {
        notify.success(
          'Medicine added successfully!',
          `${saved.name} (Batch ${saved.batch_number}) saved with opening stock ${saved.stock_quantity}.`
        );
      }
    } catch (err) {
      const classified = notify.notifyError(
        editingMed ? 'Update medicine' : 'Add medicine',
        err
      );
      setFormError(classified.message);
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingMed || deleting || archiving) return;
    const targetName = deletingMed.name;
    setDeleting(true);
    setDeleteError('');
    try {
      await deleteMedicine(deletingMed.id);
      removeBreakBulkConfig(deletingMed.id);
      setDeletingMed(null);
      setArchiveReason('');
      await onRefresh();
      notify.success(
        'Medicine deleted successfully!',
        `${targetName} was permanently removed.`
      );
    } catch (err) {
      const classified = notify.notifyError('Delete medicine', err);
      setDeleteError(classified.message);
    } finally {
      setDeleting(false);
    }
  };

  const handleConfirmArchive = async () => {
    if (!deletingMed || archiving || deleting) return;
    const targetName = deletingMed.name;
    setArchiving(true);
    setDeleteError('');
    try {
      await archiveMedicine(deletingMed.id, archiveReason);
      setDeletingMed(null);
      setArchiveReason('');
      await onRefresh();
      notify.success(
        'Medicine archived successfully!',
        `${targetName} is hidden from POS while sales and stock history remain intact.`
      );
    } catch (err) {
      const classified = notify.notifyError('Archive medicine', err);
      setDeleteError(classified.message);
    } finally {
      setArchiving(false);
    }
  };

  const handleRestoreMedicine = async (med: Medicine) => {
    if (restoringId) return;
    setRestoringId(med.id);
    setRestoreError('');
    try {
      await restoreMedicine(med.id);
      setHistoryRefreshKey((k) => k + 1);
      await onRefresh();
      notify.success(
        'Medicine restored successfully!',
        `${med.name} is active and available in POS again.`
      );
    } catch (err) {
      const classified = notify.notifyError('Restore medicine', err);
      setRestoreError(classified.message);
    } finally {
      setRestoringId(null);
    }
  };

  const findSupplierForMedicine = (med: Medicine): Supplier | undefined => {
    if (med.supplier_id) {
      const byId = suppliers.find((s) => s.id === med.supplier_id);
      if (byId) return byId;
    }
    if (med.supplier_name.trim()) {
      const lower = med.supplier_name.trim().toLowerCase();
      return suppliers.find((s) => s.name.trim().toLowerCase() === lower);
    }
    return undefined;
  };

  const handleWhatsAppReorderItem = (med: Medicine) => {
    const matched = findSupplierForMedicine(med);
    const targetSupplier: Supplier = matched ?? {
      id: '',
      name: med.supplier_name.trim() || 'Supplier',
      phone: '',
      location: '',
      created_at: '',
    };
    const msg = buildSupplierRestockWhatsAppText(targetSupplier, profile, [med]);
    const url = buildWhatsAppUrl(msg, matched?.phone || undefined);
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const lowStockBySupplier = useMemo(() => {
    const lowItems = activeMedicines.filter((m) => isLowStock(m.stock_quantity));
    const groups = new Map<string, { supplier: Supplier; items: Medicine[] }>();
    const unassigned: Medicine[] = [];

    for (const med of lowItems) {
      const matched = findSupplierForMedicine(med);
      if (!matched) {
        unassigned.push(med);
        continue;
      }
      const existing = groups.get(matched.id) ?? { supplier: matched, items: [] };
      existing.items.push(med);
      groups.set(matched.id, existing);
    }

    return {
      groups: Array.from(groups.values()),
      unassigned,
    };
  }, [activeMedicines, suppliers]);

  const openRestockModal = (med: Medicine) => {
    setRestockMed(med);
    setRestockQty('');
    setRestockBatch(med.batch_number);
    setRestockExpiry(med.expiry_date);
    setRestockIdemKey(createMovementIdempotencyKey('restock'));
    setRestockError('');
  };

  const openAdjustModal = (
    med: Medicine,
    initialType: AdjustModalType = 'manual_adjustment'
  ) => {
    setAdjustMed(med);
    setAdjustType(initialType);
    setAdjustDirection(
      initialType === 'stock_received' || initialType === 'customer_return'
        ? 'add'
        : 'remove'
    );
    setAdjustQty('');
    setAdjustReason('');
    setAdjustNotes('');
    setAdjustIdemKey(createMovementIdempotencyKey('adjust'));
    setAdjustError('');
  };

  const handleOpenSaleReceipt = async (saleId: string) => {
    setReceiptLoadError('');
    try {
      const sale = await loadSaleById(saleId);
      if (!sale) {
        const msg = 'The related sale receipt could not be found.';
        setReceiptLoadError(msg);
        notify.warning('Receipt not found', msg);
        return;
      }
      setReceiptSale(sale);
    } catch (err) {
      const classified = notify.notifyError('Open receipt', err);
      setReceiptLoadError(classified.message);
    }
  };

  const adjustSignedDelta = (() => {
    const n = Number(adjustQty);
    if (!Number.isInteger(n) || n <= 0) return 0;
    if (adjustType === 'stock_received' || adjustType === 'customer_return') return n;
    if (adjustType === 'damaged' || adjustType === 'expired') return -n;
    return adjustDirection === 'add' ? n : -n;
  })();

  const handleConfirmAdjust = async (e: FormEvent) => {
    e.preventDefault();
    if (!adjustMed || adjustSaving) return;
    setAdjustError('');

    const qtyNum = Number(adjustQty);
    if (!Number.isInteger(qtyNum) || qtyNum <= 0) {
      return setAdjustError('Please enter a whole number greater than 0.');
    }

    const delta = adjustSignedDelta;
    if (adjustMed.stock_quantity + delta < 0) {
      return setAdjustError(
        `Cannot remove ${Math.abs(delta)} — only ${adjustMed.stock_quantity} available.`
      );
    }

    const cleanReason = adjustReason.trim();
    if (!cleanReason) {
      return setAdjustError('Please provide a reason for this stock movement.');
    }

    const targetName = adjustMed.name;
    setAdjustSaving(true);
    try {
      const result = await adjustMedicineStock({
        medicineId: adjustMed.id,
        movementType: adjustType,
        quantityChange: delta,
        reason: cleanReason,
        notes: adjustNotes,
        idempotencyKey: adjustIdemKey || createMovementIdempotencyKey('adjust'),
      });
      setAdjustMed(null);
      setHistoryRefreshKey((k) => k + 1);
      await onRefresh();
      if (result.duplicate) {
        notify.info(
          'Stock adjustment already recorded',
          `${targetName} adjustment was already saved earlier.`
        );
      } else {
        const deltaLabel = delta > 0 ? `+${delta}` : `${delta}`;
        notify.success(
          'Stock adjusted successfully!',
          `${targetName} (${deltaLabel}) — new stock: ${result.stockQuantity}.`
        );
      }
    } catch (err) {
      const classified = notify.notifyError('Stock adjustment', err);
      setAdjustError(classified.message);
    } finally {
      setAdjustSaving(false);
    }
  };

  const restockBulkConfig = restockMed ? getBreakBulkConfigForMedicine(restockMed) : null;
  const restockAddedUnits = (() => {
    const n = Number(restockQty);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.round(n) * (restockBulkConfig ? restockBulkConfig.tabletsInPack : 1);
  })();
  const restockNewTotal = (restockMed?.stock_quantity ?? 0) + restockAddedUnits;

  const handleConfirmRestock = async (e: FormEvent) => {
    e.preventDefault();
    if (!restockMed || restockSaving) return;
    setRestockError('');

    const qtyNum = Number(restockQty);
    if (!Number.isInteger(qtyNum) || qtyNum <= 0) {
      return setRestockError(
        restockBulkConfig
          ? 'Please enter how many whole packs arrived (at least 1).'
          : 'Please enter how many units arrived (at least 1).'
      );
    }
    if (!restockBatch.trim()) {
      return setRestockError('Batch Number is required.');
    }
    if (!restockExpiry) {
      return setRestockError('Expiry Date is required.');
    }

    const targetName = restockMed.name;
    const cleanBatch = restockBatch.trim();
    const isNewBatch =
      cleanBatch !== restockMed.batch_number || restockExpiry !== restockMed.expiry_date;

    setRestockSaving(true);
    try {
      const added = qtyNum * (restockBulkConfig ? restockBulkConfig.tabletsInPack : 1);
      const result = await adjustMedicineStock({
        medicineId: restockMed.id,
        movementType: 'stock_received',
        quantityChange: added,
        reason: 'Quick Restock',
        notes: restockBulkConfig ? `${qtyNum} pack(s) received` : `${added} unit(s) received`,
        newBatchNumber: cleanBatch,
        newExpiryDate: restockExpiry,
        idempotencyKey: restockIdemKey || createMovementIdempotencyKey('restock'),
      });
      setRestockMed(null);
      setHistoryRefreshKey((k) => k + 1);
      await onRefresh();
      if (result.duplicate) {
        notify.info(
          'Restock already recorded',
          `${targetName} restock was already saved earlier.`
        );
      } else {
        notify.success(
          isNewBatch ? 'Batch restocked successfully!' : 'Stock restocked successfully!',
          `Added +${added} to ${targetName} (Batch ${cleanBatch}) — new stock: ${result.stockQuantity}.`
        );
      }
    } catch (err) {
      const classified = notify.notifyError('Quick restock', err);
      setRestockError(classified.message);
    } finally {
      setRestockSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100 sm:text-3xl">
            Medicines
          </h1>
          <p className="mt-0.5 text-sm font-medium text-slate-500 dark:text-slate-400">
            Manage stock levels, batches, expiry dates, and audit history
          </p>
        </div>
        {activeTab === 'medicines' && (
          <button
            type="button"
            onClick={openAddModal}
            className="flex min-h-14 shrink-0 items-center justify-center gap-2 rounded-2xl bg-teal-700 px-6 py-3.5 text-base font-extrabold text-white shadow-lg shadow-teal-700/20 transition hover:bg-teal-800 active:scale-[0.99] dark:bg-teal-600 dark:hover:bg-teal-500"
          >
            <Plus className="h-5 w-5 stroke-[2.5]" />
            Add Medicine
          </button>
        )}
      </div>

      {/* View Tabs: Medicines | Stock History */}
      <div
        role="tablist"
        aria-label="Inventory sections"
        className="inline-grid w-full grid-cols-2 gap-1 rounded-2xl bg-white p-1.5 shadow-xs ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800 sm:w-auto"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'medicines'}
          onClick={() => setActiveTab('medicines')}
          className={`flex min-h-11 items-center justify-center gap-2 rounded-xl px-5 text-sm font-extrabold transition ${
            activeTab === 'medicines'
              ? 'bg-teal-700 text-white shadow-xs dark:bg-teal-600'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
          }`}
        >
          <Package className="h-4 w-4" />
          Medicines
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'history'}
          onClick={() => setActiveTab('history')}
          className={`flex min-h-11 items-center justify-center gap-2 rounded-xl px-5 text-sm font-extrabold transition ${
            activeTab === 'history'
              ? 'bg-teal-700 text-white shadow-xs dark:bg-teal-600'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
          }`}
        >
          <History className="h-4 w-4" />
          Stock History
        </button>
      </div>

      {receiptLoadError && (
        <div className="flex items-center justify-between gap-2 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/55 dark:text-red-300">
          <span>{receiptLoadError}</span>
          <button
            type="button"
            onClick={() => setReceiptLoadError('')}
            className="rounded-lg p-1 hover:bg-red-100 dark:hover:bg-red-900/50"
            aria-label="Dismiss error"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {restoreError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/55 dark:text-red-300"
        >
          <span>{restoreError}</span>
          <button
            type="button"
            onClick={() => setRestoreError('')}
            className="rounded-lg p-1 hover:bg-red-100 dark:hover:bg-red-900/50"
            aria-label="Dismiss restore error"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {activeTab === 'medicines' && !batchesLoading && batchesError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-200"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              Could not load batch records ({batchesError}). Batch-protected actions remain safely locked until batch status is confirmed.
            </span>
          </span>
          <button
            type="button"
            onClick={retryLoadBatches}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-white px-3 py-1.5 text-xs font-extrabold text-amber-900 ring-1 ring-amber-300 transition hover:bg-amber-100 dark:bg-slate-900 dark:text-amber-200 dark:ring-amber-700 dark:hover:bg-amber-950"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Retry
          </button>
        </div>
      )}

      {activeTab === 'history' ? (
        <StockHistoryView
          profile={profile}
          medicines={medicines}
          refreshKey={historyRefreshKey}
          onOpenSaleReceipt={(saleId) => void handleOpenSaleReceipt(saleId)}
        />
      ) : (
        <>

      {/* Interactive Summary / Quick-Filter Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        {/* All Stock */}
        <button
          type="button"
          aria-pressed={alertFilter === 'all'}
          onClick={() => setFilter('all')}
          className={`group relative flex flex-col justify-between overflow-hidden rounded-3xl border p-4 text-left transition-all duration-150 active:scale-[0.99] sm:p-5 ${
            alertFilter === 'all'
              ? 'border-teal-600 bg-gradient-to-br from-teal-50/90 via-white to-white shadow-md shadow-teal-900/5 ring-2 ring-teal-600/20 dark:border-teal-500 dark:from-teal-950/60 dark:via-slate-900 dark:to-slate-900 dark:ring-teal-500/25'
              : 'border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)] hover:border-teal-300 hover:shadow-sm dark:border-slate-800 dark:bg-slate-900 dark:hover:border-teal-700'
          }`}
        >
          <div className="flex w-full items-start justify-between gap-2">
            <p
              className={`text-xs font-bold uppercase tracking-wider ${
                alertFilter === 'all'
                  ? 'text-teal-800 dark:text-teal-300'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              All Stock
            </p>
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl transition sm:h-11 sm:w-11 ${
                alertFilter === 'all'
                  ? 'bg-teal-700 text-white shadow-sm shadow-teal-700/25 dark:bg-teal-500 dark:text-slate-950'
                  : 'bg-teal-50 text-teal-700 group-hover:bg-teal-100 dark:bg-teal-950/70 dark:text-teal-300'
              }`}
            >
              <Package className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-2.5 text-3xl font-extrabold tracking-tight text-slate-950 tabular-nums dark:text-slate-100">
            {counts.active}
          </p>
          <div className="mt-2 flex w-full items-center justify-between gap-2">
            <span className="truncate text-xs font-medium text-slate-500 dark:text-slate-400">
              Total medicines
            </span>
            {alertFilter === 'all' && (
              <span className="shrink-0 rounded-full bg-teal-100 px-2 py-0.5 text-[10px] font-bold text-teal-800 dark:bg-teal-900/80 dark:text-teal-200">
                Active
              </span>
            )}
          </div>
        </button>

        {/* Low Stock */}
        <button
          type="button"
          aria-pressed={alertFilter === 'low-stock'}
          onClick={() => setFilter('low-stock')}
          className={`group relative flex flex-col justify-between overflow-hidden rounded-3xl border p-4 text-left transition-all duration-150 active:scale-[0.99] sm:p-5 ${
            alertFilter === 'low-stock'
              ? 'border-red-500 bg-gradient-to-br from-red-50 via-white to-white shadow-md shadow-red-900/5 ring-2 ring-red-500/20 dark:border-red-500 dark:from-red-950/55 dark:via-slate-900 dark:to-slate-900 dark:ring-red-500/25'
              : counts.lowStock > 0
                ? 'border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)] hover:border-red-300 hover:shadow-sm dark:border-slate-800 dark:bg-slate-900 dark:hover:border-red-700/80'
                : 'border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)] hover:border-emerald-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-emerald-700'
          }`}
        >
          <div className="flex w-full items-start justify-between gap-2">
            <p
              className={`text-xs font-bold uppercase tracking-wider ${
                alertFilter === 'low-stock'
                  ? 'text-red-700 dark:text-red-300'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              Low Stock
            </p>
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl transition sm:h-11 sm:w-11 ${
                counts.lowStock === 0
                  ? alertFilter === 'low-stock'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/70 dark:text-emerald-400'
                  : alertFilter === 'low-stock'
                    ? 'bg-red-600 text-white shadow-sm shadow-red-600/25'
                    : 'bg-red-50 text-red-600 group-hover:bg-red-100 dark:bg-red-950/70 dark:text-red-400'
              }`}
            >
              {counts.lowStock > 0 ? (
                <AlertTriangle className="h-5 w-5" />
              ) : (
                <CheckCircle2 className="h-5 w-5" />
              )}
            </div>
          </div>
          <p
            className={`mt-2.5 text-3xl font-extrabold tracking-tight tabular-nums ${
              counts.lowStock > 0
                ? 'text-red-600 dark:text-red-400'
                : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {counts.lowStock}
          </p>
          <div className="mt-2 flex w-full items-center justify-between gap-2">
            <span className="truncate text-xs font-medium text-slate-500 dark:text-slate-400">
              {counts.lowStock === 0
                ? 'Well stocked'
                : counts.outOfStock > 0
                  ? `${counts.outOfStock} out of stock`
                  : 'Below 5 units'}
            </span>
            {alertFilter === 'low-stock' && (
              <span className="shrink-0 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-bold text-red-700 dark:bg-red-900/70 dark:text-red-200">
                Active
              </span>
            )}
          </div>
        </button>

        {/* Expiring (30d) */}
        <button
          type="button"
          aria-pressed={alertFilter === 'expiring'}
          onClick={() => setFilter('expiring')}
          className={`group relative flex flex-col justify-between overflow-hidden rounded-3xl border p-4 text-left transition-all duration-150 active:scale-[0.99] sm:p-5 ${
            alertFilter === 'expiring'
              ? 'border-orange-500 bg-gradient-to-br from-orange-50 via-white to-white shadow-md shadow-orange-900/5 ring-2 ring-orange-500/20 dark:border-orange-500 dark:from-orange-950/55 dark:via-slate-900 dark:to-slate-900 dark:ring-orange-500/25'
              : counts.expiring > 0
                ? 'border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)] hover:border-orange-300 hover:shadow-sm dark:border-slate-800 dark:bg-slate-900 dark:hover:border-orange-700/80'
                : 'border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)] hover:border-emerald-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-emerald-700'
          }`}
        >
          <div className="flex w-full items-start justify-between gap-2">
            <p
              className={`text-xs font-bold uppercase tracking-wider ${
                alertFilter === 'expiring'
                  ? 'text-orange-700 dark:text-orange-300'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              Expiring (30d)
            </p>
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl transition sm:h-11 sm:w-11 ${
                counts.expiring === 0
                  ? alertFilter === 'expiring'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/70 dark:text-emerald-400'
                  : alertFilter === 'expiring'
                    ? 'bg-orange-500 text-white shadow-sm shadow-orange-500/25'
                    : 'bg-orange-50 text-orange-600 group-hover:bg-orange-100 dark:bg-orange-950/70 dark:text-orange-400'
              }`}
            >
              {counts.expiring > 0 ? (
                <Clock className="h-5 w-5" />
              ) : (
                <CheckCircle2 className="h-5 w-5" />
              )}
            </div>
          </div>
          <p
            className={`mt-2.5 text-3xl font-extrabold tracking-tight tabular-nums ${
              counts.expiring > 0
                ? 'text-orange-600 dark:text-orange-400'
                : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {counts.expiring}
          </p>
          <div className="mt-2 flex w-full items-center justify-between gap-2">
            <span className="truncate text-xs font-medium text-slate-500 dark:text-slate-400">
              {counts.expiring > 0 ? 'Sell soon or check' : 'All stock fresh'}
            </span>
            {alertFilter === 'expiring' && (
              <span className="shrink-0 rounded-full bg-orange-100 px-2 py-0.5 text-[10px] font-bold text-orange-800 dark:bg-orange-900/70 dark:text-orange-200">
                Active
              </span>
            )}
          </div>
        </button>

        {/* Expired */}
        <button
          type="button"
          aria-pressed={alertFilter === 'expired'}
          onClick={() => setFilter('expired')}
          className={`group relative flex flex-col justify-between overflow-hidden rounded-3xl border p-4 text-left transition-all duration-150 active:scale-[0.99] sm:p-5 ${
            alertFilter === 'expired'
              ? 'border-red-600 bg-red-600 text-white shadow-md shadow-red-600/20 ring-2 ring-red-500/30'
              : counts.expired > 0
                ? 'border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)] hover:border-red-300 hover:shadow-sm dark:border-slate-800 dark:bg-slate-900 dark:hover:border-red-700/80'
                : 'border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)] hover:border-emerald-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-emerald-700'
          }`}
        >
          <div className="flex w-full items-start justify-between gap-2">
            <p
              className={`text-xs font-bold uppercase tracking-wider ${
                alertFilter === 'expired'
                  ? 'text-red-100'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              Expired
            </p>
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl transition sm:h-11 sm:w-11 ${
                alertFilter === 'expired'
                  ? 'bg-white/20 text-white'
                  : counts.expired > 0
                    ? 'bg-red-50 text-red-600 group-hover:bg-red-100 dark:bg-red-950/70 dark:text-red-400'
                    : 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/70 dark:text-emerald-400'
              }`}
            >
              {counts.expired > 0 ? (
                <ShieldAlert className="h-5 w-5" />
              ) : (
                <CheckCircle2 className="h-5 w-5" />
              )}
            </div>
          </div>
          <p
            className={`mt-2.5 text-3xl font-extrabold tracking-tight tabular-nums ${
              alertFilter === 'expired'
                ? 'text-white'
                : counts.expired > 0
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {counts.expired}
          </p>
          <div className="mt-2 flex w-full items-center justify-between gap-2">
            <span
              className={`truncate text-xs font-medium ${
                alertFilter === 'expired'
                  ? 'text-red-50'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {counts.expired > 0 ? 'Blocked from sale' : 'None expired'}
            </span>
            {alertFilter === 'expired' && (
              <span className="shrink-0 rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-bold text-white">
                Active
              </span>
            )}
          </div>
        </button>
      </div>

      {/* Modern Toolbar: Search + Category + View Switcher */}
      <div className="rounded-3xl border border-slate-200 bg-white p-3 shadow-xs dark:border-slate-800 dark:bg-slate-900 sm:p-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-teal-700 dark:text-teal-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, generic name, brand, or batch..."
              className="h-12 w-full rounded-2xl border border-slate-200 bg-slate-50 pl-12 pr-11 text-sm font-medium text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-950"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200"
                aria-label="Clear search"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filter by category"
              className="h-12 flex-1 rounded-2xl border border-slate-200 bg-slate-50 px-3.5 text-sm font-bold text-slate-800 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900 md:w-48 md:flex-none"
            >
              <option value="All">All Categories</option>
              {MEDICINE_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            {/* Desktop Grid / Table Toggle */}
            <div
              role="group"
              aria-label="View mode"
              className="hidden items-center gap-1 rounded-2xl bg-slate-100 p-1 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:ring-slate-700 md:flex"
            >
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                aria-pressed={viewMode === 'grid'}
                title="Card view"
                className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
                  viewMode === 'grid'
                    ? 'bg-white text-teal-700 shadow-xs dark:bg-slate-900 dark:text-teal-300'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <LayoutGrid className="h-4.5 w-4.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                aria-pressed={viewMode === 'table'}
                title="Table view"
                className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
                  viewMode === 'table'
                    ? 'bg-white text-teal-700 shadow-xs dark:bg-slate-900 dark:text-teal-300'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <List className="h-4.5 w-4.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Active Result Bar */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-xs font-semibold text-slate-500 dark:border-slate-800 dark:text-slate-400">
          <div className="flex flex-wrap items-center gap-2.5">
            <span>
              Showing{' '}
              <span className="font-extrabold text-slate-800 dark:text-slate-200">
                {filtered.length}
              </span>{' '}
              of {alertFilter === 'archived' ? counts.archived : counts.active}{' '}
              {alertFilter === 'archived' ? 'archived' : 'active'}{' '}
              {(alertFilter === 'archived' ? counts.archived : counts.active) === 1
                ? 'medicine'
                : 'medicines'}
            </span>
            {(counts.archived > 0 || alertFilter === 'archived') && (
              <button
                type="button"
                onClick={() =>
                  setFilter(alertFilter === 'archived' ? 'all' : 'archived')
                }
                aria-pressed={alertFilter === 'archived'}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold transition ${
                  alertFilter === 'archived'
                    ? 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                <Archive className="h-3 w-3" />
                Archived ({counts.archived})
              </button>
            )}
          </div>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearAllFilters}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 font-bold text-teal-700 transition hover:bg-teal-50 dark:text-teal-300 dark:hover:bg-teal-950/60"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Clear filters
            </button>
          )}
        </div>
      </div>

      {/* Grouped Reorder Banner when viewing Low Stock */}
      {alertFilter === 'low-stock' &&
        (lowStockBySupplier.groups.length > 0 || lowStockBySupplier.unassigned.length > 0) && (
          <section className="rounded-3xl border border-emerald-200 bg-emerald-50/70 p-4 dark:border-emerald-800/70 dark:bg-emerald-950/35 sm:p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-emerald-600 text-white shadow-xs">
                  <MessageCircle className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-sm font-extrabold text-emerald-950 dark:text-emerald-200 sm:text-base">
                    Quick Reorder on WhatsApp
                  </h2>
                  <p className="text-xs font-medium text-emerald-800/90 dark:text-emerald-300/90">
                    Low and out-of-stock medicines grouped by supplier
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {lowStockBySupplier.groups.map(({ supplier, items }) => (
                <button
                  key={supplier.id}
                  type="button"
                  onClick={() => {
                    const msg = buildSupplierRestockWhatsAppText(
                      supplier,
                      profile,
                      items
                    );
                    const url = buildWhatsAppUrl(msg, supplier.phone);
                    window.open(url, '_blank', 'noopener,noreferrer');
                  }}
                  className="inline-flex min-h-11 items-center gap-2 rounded-2xl bg-emerald-600 px-4 py-2 text-xs font-extrabold text-white shadow-xs transition hover:bg-emerald-700 active:scale-[0.98] sm:text-sm"
                >
                  <MessageCircle className="h-4 w-4 shrink-0" />
                  <span>
                    {supplier.name} ({items.length})
                  </span>
                </button>
              ))}
              {lowStockBySupplier.unassigned.length > 0 && (
                <span className="inline-flex min-h-11 items-center rounded-2xl border border-amber-200 bg-white px-3.5 text-xs font-bold text-amber-800 dark:border-amber-800/70 dark:bg-slate-900 dark:text-amber-300">
                  {lowStockBySupplier.unassigned.length}{' '}
                  {lowStockBySupplier.unassigned.length === 1 ? 'item has' : 'items have'} no supplier assigned
                </span>
              )}
            </div>
          </section>
        )}

      {/* Empty State */}
      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-slate-300 bg-white px-6 py-16 text-center dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-teal-50 text-teal-600 dark:bg-teal-950/70 dark:text-teal-300">
            <Pill className="h-7 w-7" />
          </div>
          <p className="text-lg font-extrabold text-slate-800 dark:text-slate-100">
            No medicines found
          </p>
          <p className="mt-1 max-w-sm text-sm text-slate-500 dark:text-slate-400">
            {hasActiveFilters
              ? 'No medicines match your current search or filters.'
              : 'Add your first medicine to start selling and tracking expiry dates.'}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2.5">
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="inline-flex min-h-12 items-center gap-2 rounded-2xl border border-slate-300 bg-white px-5 text-sm font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <RotateCcw className="h-4 w-4" />
                Clear filters
              </button>
            )}
            <button
              type="button"
              onClick={openAddModal}
              className="inline-flex min-h-12 items-center gap-2 rounded-2xl bg-teal-700 px-5 text-sm font-extrabold text-white shadow-sm hover:bg-teal-800 dark:bg-teal-600 dark:hover:bg-teal-500"
            >
              <Plus className="h-4 w-4" />
              Add Medicine
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Modern Desktop Table View */}
          {viewMode === 'table' && (
            <div className="hidden overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900 md:block">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50/90 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-800/70 dark:text-slate-400">
                    <tr>
                      <th className="px-5 py-3.5">Medicine</th>
                      <th className="px-4 py-3.5">Category</th>
                      <th className="px-4 py-3.5">Price</th>
                      <th className="px-4 py-3.5">Stock</th>
                      <th className="px-4 py-3.5">Batch &amp; Expiry</th>
                      <th className="px-4 py-3.5">Status</th>
                      <th className="px-5 py-3.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filtered.map((med) => {
                      const expiryStatus = getExpiryStatus(med.expiry_date);
                      const low = isLowStock(med.stock_quantity);
                      const bulkConfig = getBreakBulkConfigForMedicine(med);
                      const medBatches = getBatchesForMedicine(med);
                      const batchesExpanded = expandedBatchIds.has(med.id);
                      return (
                        <Fragment key={med.id}>
                          <tr
                            className={`transition hover:bg-slate-50/90 dark:hover:bg-slate-800/50 ${
                              expiryStatus === 'expired'
                                ? 'bg-red-50/35 dark:bg-red-950/20'
                                : ''
                            }`}
                          >
                          <td className="px-5 py-4">
                            <p className="font-extrabold text-slate-900 dark:text-slate-100">
                              {med.name}
                              {med.strength ? (
                                <span className="ml-1 font-semibold text-slate-500 dark:text-slate-400">
                                  {med.strength}
                                </span>
                              ) : null}
                            </p>
                            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                              {med.generic_name}
                              {med.brand ? ` • ${med.brand}` : ''}
                            </p>
                          </td>
                          <td className="px-4 py-4">
                            <span className="inline-block rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                              {med.category}
                            </span>
                          </td>
                          <td className="px-4 py-4">
                            <p className="font-extrabold text-teal-700 tabular-nums dark:text-teal-300">
                              {formatGHS(med.selling_price)}
                            </p>
                            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                              {bulkConfig
                                ? `Strip ${formatShortGHS(bulkConfig.stripPrice)} • Pack ${formatShortGHS(bulkConfig.packPrice)}`
                                : `Cost ${formatGHS(med.cost_price)}`}
                            </p>
                          </td>
                          <td className="px-4 py-4">
                            <p
                              className={`font-extrabold tabular-nums ${
                                low
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {formatStockDisplay(med, bulkConfig)}
                            </p>
                          </td>
                          <td className="px-4 py-4">
                            <p className="text-xs font-bold text-slate-800 dark:text-slate-200">
                              {med.batch_number}
                            </p>
                            <p
                              className={`text-xs font-semibold ${
                                expiryStatus === 'expired'
                                  ? 'text-red-600 dark:text-red-400'
                                  : expiryStatus === 'expiring'
                                    ? 'text-orange-600 dark:text-orange-400'
                                    : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              Exp: {formatDate(med.expiry_date)}
                            </p>
                          </td>
                          <td className="px-4 py-4">
                            <MedicineBadges medicine={med} compact />
                          </td>
                          <td className="px-5 py-4">
                            <div className="flex items-center justify-end gap-1.5">
                              {med.is_archived ? (
                                <span
                                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-300 bg-slate-100 px-3 text-xs font-extrabold text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                                  title="Archived — hidden from POS"
                                >
                                  <Archive className="h-3.5 w-3.5" />
                                  Archived
                                </span>
                              ) : expiryStatus === 'expired' ? (
                                <button
                                  type="button"
                                  onClick={() => onSellMedicine(med)}
                                  className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-red-300 bg-red-50 px-3 text-xs font-extrabold text-red-700 transition hover:bg-red-100 dark:border-red-800/80 dark:bg-red-950/60 dark:text-red-300"
                                  title="Expired — cannot sell"
                                >
                                  <ShieldAlert className="h-3.5 w-3.5" />
                                  Blocked
                                </button>
                              ) : med.stock_quantity <= 0 ? (
                                <button
                                  type="button"
                                  onClick={() => openRestockModal(med)}
                                  className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-teal-700 px-3.5 text-xs font-extrabold text-white shadow-xs transition hover:bg-teal-800 active:scale-[0.98] dark:bg-teal-600 dark:hover:bg-teal-500"
                                >
                                  <PackagePlus className="h-3.5 w-3.5" />
                                  Restock
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => onSellMedicine(med)}
                                  className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-teal-700 px-3.5 text-xs font-extrabold text-white shadow-xs transition hover:bg-teal-800 active:scale-[0.98] dark:bg-teal-600 dark:hover:bg-teal-500"
                                >
                                  <ShoppingCart className="h-3.5 w-3.5" />
                                  Sell
                                </button>
                              )}
                              {low && expiryStatus !== 'expired' && (
                                <button
                                  type="button"
                                  onClick={() => handleWhatsAppReorderItem(med)}
                                  className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-700 transition hover:bg-emerald-100 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300"
                                  aria-label={`Order ${med.name} on WhatsApp`}
                                  title="WhatsApp supplier to restock"
                                >
                                  <MessageCircle className="h-4 w-4" />
                                </button>
                              )}
                              {low && med.stock_quantity > 0 && expiryStatus !== 'expired' && (
                                <button
                                  type="button"
                                  onClick={() => openRestockModal(med)}
                                  className="flex h-10 w-10 items-center justify-center rounded-xl border border-teal-200 bg-teal-50 text-teal-700 transition hover:bg-teal-100 dark:border-teal-800/70 dark:bg-teal-950/60 dark:text-teal-300"
                                  aria-label={`Quick restock ${med.name}`}
                                  title="Quick restock"
                                >
                                  <PackagePlus className="h-4 w-4" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  openAdjustModal(
                                    med,
                                    expiryStatus === 'expired' ? 'expired' : 'manual_adjustment'
                                  )
                                }
                                className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 transition hover:border-teal-400 hover:bg-teal-50 hover:text-teal-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-teal-500 dark:hover:bg-teal-950/60"
                                aria-label={`Adjust stock for ${med.name}`}
                                title="Adjust stock (damage, expiry, return)"
                              >
                                <SlidersHorizontal className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditModal(med)}
                                className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 transition hover:border-teal-400 hover:bg-teal-50 hover:text-teal-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-teal-500 dark:hover:bg-teal-950/60"
                                aria-label={`Edit ${med.name}`}
                                title="Edit"
                              >
                                <Pencil className="h-4 w-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => toggleExpandBatches(med.id)}
                                aria-expanded={batchesExpanded}
                                className="flex h-10 items-center gap-1 rounded-xl border border-teal-200 bg-teal-50 px-2.5 text-xs font-bold text-teal-800 transition hover:bg-teal-100 dark:border-teal-800/70 dark:bg-teal-950/60 dark:text-teal-300"
                                title={
                                  batchesError
                                    ? 'Batch records unavailable — click to retry'
                                    : 'View batches'
                                }
                              >
                                <Layers className="h-3.5 w-3.5" />
                                <span>
                                  {batchesLoading
                                    ? '…'
                                    : batchesError
                                      ? '!'
                                      : medBatches.length}
                                </span>
                                {batchesExpanded ? (
                                  <ChevronUp className="h-3.5 w-3.5" />
                                ) : (
                                  <ChevronDown className="h-3.5 w-3.5" />
                                )}
                              </button>
                              {med.is_archived ? (
                                <button
                                  type="button"
                                  disabled={restoringId === med.id}
                                  onClick={() => void handleRestoreMedicine(med)}
                                  className="flex h-10 items-center gap-1 rounded-xl border border-teal-200 bg-teal-50 px-2.5 text-xs font-bold text-teal-800 transition hover:bg-teal-100 disabled:opacity-60 dark:border-teal-800/70 dark:bg-teal-950/60 dark:text-teal-300"
                                  title="Restore to active inventory"
                                >
                                  {restoringId === med.id ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <ArchiveRestore className="h-3.5 w-3.5" />
                                  )}
                                  Restore
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDeleteError('');
                                    setArchiveReason('');
                                    setDeletingMed(med);
                                  }}
                                  className="flex h-10 w-10 items-center justify-center rounded-xl border border-amber-200 bg-amber-50 text-amber-700 transition hover:bg-amber-100 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300 dark:hover:bg-amber-950/80"
                                  aria-label={`Archive or remove ${med.name}`}
                                  title="Archive or remove"
                                >
                                  <Archive className="h-4 w-4" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {batchesExpanded && (
                          <tr className="bg-slate-50/60 dark:bg-slate-900/60">
                            <td colSpan={7} className="px-5 py-3">
                              <MedicineBatchesPanel
                                medicine={med}
                                batches={medBatches}
                                usingFallback={batchesFallback}
                                loading={batchesLoading}
                                error={batchesError}
                                onRetry={retryLoadBatches}
                              />
                            </td>
                          </tr>
                        )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Modern Card Grid (Always shown on mobile, or on desktop in Grid mode) */}
          <div
            className={`grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 ${
              viewMode === 'table' ? 'md:hidden' : ''
            }`}
          >
            {filtered.map((med) => {
              const expiryStatus = getExpiryStatus(med.expiry_date);
              const low = isLowStock(med.stock_quantity);
              const bulkConfig = getBreakBulkConfigForMedicine(med);
              const stripeColor =
                expiryStatus === 'expired'
                  ? 'bg-red-600'
                  : expiryStatus === 'expiring'
                    ? 'bg-orange-500'
                    : low
                      ? 'bg-red-400'
                      : 'bg-teal-500';
              const stockPct = Math.min(
                100,
                Math.max(
                  med.stock_quantity > 0 ? 8 : 0,
                  Math.round(
                    (med.stock_quantity / (bulkConfig ? bulkConfig.tabletsInPack * 2 : 30)) * 100
                  )
                )
              );

              return (
                <article
                  key={med.id}
                  className={`group relative flex flex-col overflow-hidden rounded-3xl border bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-md dark:bg-slate-900 ${
                    expiryStatus === 'expired'
                      ? 'border-red-300 dark:border-red-800/80'
                      : expiryStatus === 'expiring'
                        ? 'border-orange-200 dark:border-orange-800/70'
                        : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  {/* Clean status accent bar */}
                  <div className={`h-1.5 w-full ${stripeColor}`} />

                  <div className="flex flex-1 flex-col p-5">
                    {/* Title & Price */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <span className="inline-block rounded-lg bg-slate-100 px-2 py-0.5 text-[11px] font-bold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {med.category}
                        </span>
                        <h3 className="mt-1.5 text-lg font-extrabold leading-snug text-slate-900 dark:text-slate-100">
                          {med.name}
                          {med.strength ? (
                            <span className="ml-1 text-base font-semibold text-slate-500 dark:text-slate-400">
                              {med.strength}
                            </span>
                          ) : null}
                        </h3>
                        <p className="truncate text-sm font-medium text-slate-500 dark:text-slate-400">
                          {med.generic_name}
                          {med.brand ? ` • ${med.brand}` : ''}
                        </p>
                      </div>

                      <div className="shrink-0 text-right">
                        <p className="text-xl font-extrabold tracking-tight text-teal-700 tabular-nums dark:text-teal-300">
                          {formatGHS(med.selling_price)}
                        </p>
                        <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          {bulkConfig
                            ? 'per tablet'
                            : `Cost ${formatGHS(med.cost_price)}`}
                        </p>
                      </div>
                    </div>

                    {/* Status Badges */}
                    {(expiryStatus !== 'ok' || low || med.requires_prescription) && (
                      <div className="mt-3">
                        <MedicineBadges medicine={med} compact />
                      </div>
                    )}

                    {/* Break Bulk Breakdown Pill */}
                    {bulkConfig && (
                      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl bg-teal-50/90 px-3.5 py-2 text-xs font-bold text-teal-800 ring-1 ring-teal-100 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/70">
                        <span>
                          Strip ({formatTabletsPerStrip(bulkConfig.tabletsPerStrip)}):{' '}
                          {formatShortGHS(bulkConfig.stripPrice)}
                        </span>
                        <span className="text-teal-400 dark:text-teal-600">•</span>
                        <span>
                          Pack ({bulkConfig.tabletsInPack}):{' '}
                          {formatShortGHS(bulkConfig.packPrice)}
                        </span>
                      </div>
                    )}

                    {/* Stock Health Bar */}
                    <div className="mt-4">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-slate-500 dark:text-slate-400">
                          Stock
                        </span>
                        <span
                          className={`font-extrabold tabular-nums ${
                            low
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {formatStockDisplay(med, bulkConfig)}
                        </span>
                      </div>
                      <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                        <div
                          className={`h-full rounded-full transition-all duration-500 ${
                            low ? 'bg-red-500' : 'bg-teal-600 dark:bg-teal-400'
                          }`}
                          style={{ width: `${stockPct}%` }}
                        />
                      </div>
                    </div>

                    {/* Batch, Expiry, Supplier Metadata */}
                    <div className="mt-3.5 space-y-1.5 rounded-2xl bg-slate-50/90 p-3 text-xs dark:bg-slate-800/60">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-500 dark:text-slate-400">
                          Batch
                        </span>
                        <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                          {med.batch_number}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 font-medium text-slate-500 dark:text-slate-400">
                          <Calendar className="h-3.5 w-3.5" />
                          Expiry
                        </span>
                        <span
                          className={`font-bold ${
                            expiryStatus === 'expired'
                              ? 'text-red-600 dark:text-red-400'
                              : expiryStatus === 'expiring'
                                ? 'text-orange-600 dark:text-orange-400'
                                : 'text-slate-800 dark:text-slate-200'
                          }`}
                        >
                          {formatDate(med.expiry_date)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 font-medium text-slate-500 dark:text-slate-400">
                          <Truck className="h-3.5 w-3.5" />
                          Supplier
                        </span>
                        <span className="truncate font-bold text-slate-800 dark:text-slate-200">
                          {med.supplier_name || '—'}
                        </span>
                      </div>
                    </div>

                    {/* Expandable Batches Viewer */}
                    {(() => {
                      const medBatches = getBatchesForMedicine(med);
                      const batchesExpanded = expandedBatchIds.has(med.id);
                      const totalBatchQty = medBatches.reduce(
                        (sum, b) => sum + b.quantity_remaining,
                        0
                      );
                      return (
                        <div className="mt-2.5 space-y-2">
                          <button
                            type="button"
                            onClick={() => toggleExpandBatches(med.id)}
                            aria-expanded={batchesExpanded}
                            className="flex min-h-10 w-full items-center justify-between rounded-2xl border border-teal-200/80 bg-teal-50/50 px-3.5 py-2 text-xs font-extrabold text-teal-800 transition hover:bg-teal-50 dark:border-teal-800/70 dark:bg-teal-950/35 dark:text-teal-300 dark:hover:bg-teal-950/60"
                          >
                            <span className="inline-flex items-center gap-1.5">
                              <Layers className="h-3.5 w-3.5" />
                              {batchesLoading
                                ? 'Batches (Loading...)'
                                : batchesError
                                  ? 'Batches (Unavailable)'
                                  : `Batches (${medBatches.length})`}
                            </span>
                            <span className="inline-flex items-center gap-1.5 tabular-nums">
                              {!batchesLoading && !batchesError && (
                                <span className="font-semibold text-teal-700/90 dark:text-teal-300/80">
                                  Total: {totalBatchQty}
                                </span>
                              )}
                              {batchesExpanded ? (
                                <ChevronUp className="h-4 w-4" />
                              ) : (
                                <ChevronDown className="h-4 w-4" />
                              )}
                            </span>
                          </button>
                          {batchesExpanded && (
                            <MedicineBatchesPanel
                              medicine={med}
                              batches={medBatches}
                              usingFallback={batchesFallback}
                              loading={batchesLoading}
                              error={batchesError}
                              onRetry={retryLoadBatches}
                            />
                          )}
                        </div>
                      );
                    })()}

                    {/* Bottom Actions */}
                    <div className="mt-auto space-y-2 pt-4">
                      {med.is_archived ? (
                        <div className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border border-slate-300 bg-slate-100 px-4 text-sm font-extrabold text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          <Archive className="h-4 w-4" />
                          Archived — Hidden from POS
                        </div>
                      ) : expiryStatus === 'expired' ? (
                        <button
                          type="button"
                          onClick={() => onSellMedicine(med)}
                          className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border border-red-300 bg-red-50 px-4 text-sm font-extrabold text-red-700 transition hover:bg-red-100 dark:border-red-800/80 dark:bg-red-950/60 dark:text-red-300"
                        >
                          <ShieldAlert className="h-4 w-4" />
                          Expired — Cannot Sell
                        </button>
                      ) : med.stock_quantity <= 0 ? (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto]">
                          <button
                            type="button"
                            onClick={() => openRestockModal(med)}
                            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-teal-700 px-4 text-sm font-extrabold text-white shadow-sm shadow-teal-700/20 transition hover:bg-teal-800 active:scale-[0.98] dark:bg-teal-600 dark:hover:bg-teal-500"
                          >
                            <PackagePlus className="h-4 w-4" />
                            Restock Now
                          </button>
                          <button
                            type="button"
                            onClick={() => handleWhatsAppReorderItem(med)}
                            className="flex min-h-12 items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 px-4 text-sm font-extrabold text-white shadow-sm transition hover:bg-emerald-700 active:scale-[0.98]"
                            title={
                              med.supplier_name
                                ? `Order from ${med.supplier_name} on WhatsApp`
                                : 'Order on WhatsApp'
                            }
                          >
                            <MessageCircle className="h-4 w-4" />
                            <span className="sm:hidden">Order on WhatsApp</span>
                          </button>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => onSellMedicine(med)}
                            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-teal-700 px-4 text-sm font-extrabold text-white shadow-sm shadow-teal-700/20 transition hover:bg-teal-800 active:scale-[0.98] dark:bg-teal-600 dark:hover:bg-teal-500"
                          >
                            <ShoppingCart className="h-4 w-4" />
                            Sell Medicine
                          </button>
                          {low && (
                            <div className="grid grid-cols-2 gap-2">
                              <button
                                type="button"
                                onClick={() => openRestockModal(med)}
                                className="flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50 px-3 text-xs font-extrabold text-teal-800 transition hover:bg-teal-100 dark:border-teal-800/70 dark:bg-teal-950/60 dark:text-teal-300"
                              >
                                <PackagePlus className="h-3.5 w-3.5" />
                                + Restock
                              </button>
                              <button
                                type="button"
                                onClick={() => handleWhatsAppReorderItem(med)}
                                className="flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs font-extrabold text-emerald-800 transition hover:bg-emerald-100 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300"
                                title={
                                  med.supplier_name
                                    ? `Order from ${med.supplier_name} on WhatsApp`
                                    : 'Order on WhatsApp'
                                }
                              >
                                <MessageCircle className="h-3.5 w-3.5" />
                                WhatsApp
                              </button>
                            </div>
                          )}
                        </>
                      )}

                      <div className="grid grid-cols-3 gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            openAdjustModal(
                              med,
                              expiryStatus === 'expired' ? 'expired' : 'manual_adjustment'
                            )
                          }
                          className="flex min-h-11 items-center justify-center gap-1.5 rounded-2xl border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-800 transition hover:border-teal-400 hover:bg-teal-50 hover:text-teal-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-teal-500 dark:hover:bg-teal-950/50 dark:hover:text-teal-300 sm:text-sm"
                          title="Adjust stock (damage, expiry, return)"
                        >
                          <SlidersHorizontal className="h-4 w-4" />
                          Adjust
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(med)}
                          className="flex min-h-11 items-center justify-center gap-1.5 rounded-2xl border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-800 transition hover:border-teal-400 hover:bg-teal-50 hover:text-teal-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-teal-500 dark:hover:bg-teal-950/50 dark:hover:text-teal-300 sm:text-sm"
                        >
                          <Pencil className="h-4 w-4" />
                          Edit
                        </button>
                        {med.is_archived ? (
                          <button
                            type="button"
                            disabled={restoringId === med.id}
                            onClick={() => void handleRestoreMedicine(med)}
                            className="flex min-h-11 items-center justify-center gap-1.5 rounded-2xl border border-teal-200 bg-teal-50 px-2.5 text-xs font-bold text-teal-800 transition hover:bg-teal-100 disabled:opacity-60 dark:border-teal-800/70 dark:bg-teal-950/60 dark:text-teal-300 sm:text-sm"
                          >
                            {restoringId === med.id ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <ArchiveRestore className="h-4 w-4" />
                            )}
                            Restore
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteError('');
                              setArchiveReason('');
                              setDeletingMed(med);
                            }}
                            className="flex min-h-11 items-center justify-center gap-1.5 rounded-2xl border border-amber-200/80 bg-amber-50 px-2.5 text-xs font-bold text-amber-800 transition hover:bg-amber-100 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300 dark:hover:bg-amber-950/80 sm:text-sm"
                          >
                            <Archive className="h-4 w-4" />
                            Archive
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}

        </>
      )}

      {/* ADD / EDIT MEDICINE MODAL */}
      {formOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-xs sm:p-6"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl dark:border dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between bg-teal-700 px-5 py-4 text-white dark:bg-teal-800">
              <h2 className="text-xl font-extrabold">
                {editingMed ? 'Edit Medicine' : 'Add New Medicine'}
              </h2>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/15 hover:bg-white/25"
                aria-label="Close form"
              >
                <X className="h-6 w-6" />
              </button>
            </div>

            <form
              onSubmit={handleSave}
              className="flex-1 space-y-4 overflow-y-auto p-5 sm:p-6"
            >
              {formError && (
                <div className="flex items-start gap-2 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                    Medicine Name *
                  </label>
                  <input
                    type="text"
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="e.g. Panadol Extra"
                    className="h-12 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                    required
                  />
                </div>

                <div>
                  <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                    Generic Name *
                  </label>
                  <input
                    type="text"
                    value={form.generic_name}
                    onChange={(e) =>
                      setForm({ ...form, generic_name: e.target.value })
                    }
                    placeholder="e.g. Paracetamol + Caffeine"
                    className="h-12 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                    required
                  />
                </div>

                <div>
                  <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                    Brand
                  </label>
                  <input
                    type="text"
                    value={form.brand}
                    onChange={(e) => setForm({ ...form, brand: e.target.value })}
                    placeholder="e.g. GSK"
                    className="h-12 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                    Category *
                  </label>
                  <select
                    value={form.category}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        category: e.target.value as MedicineCategory,
                      })
                    }
                    className="h-12 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-base font-medium text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                  >
                    {MEDICINE_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                    Strength
                  </label>
                  <input
                    type="text"
                    value={form.strength}
                    onChange={(e) => setForm({ ...form, strength: e.target.value })}
                    placeholder="e.g. 500mg, 100ml"
                    className="h-12 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                  />
                </div>

                <div className="sm:col-span-2">
                  <p className="mb-1.5 text-sm font-bold text-slate-700 dark:text-slate-300">
                    Sell by Tablet/Strip?
                  </p>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => handleToggleBulk(false)}
                      className={`min-h-13 rounded-2xl border-2 text-base font-extrabold transition ${
                        !form.sell_by_tablet_strip
                          ? 'border-teal-700 bg-teal-700 text-white dark:border-teal-500 dark:bg-teal-600'
                          : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      No
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleBulk(true)}
                      className={`min-h-13 rounded-2xl border-2 text-base font-extrabold transition ${
                        form.sell_by_tablet_strip
                          ? 'border-teal-700 bg-teal-700 text-white dark:border-teal-500 dark:bg-teal-600'
                          : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      Yes
                    </button>
                  </div>
                </div>

                {form.sell_by_tablet_strip ? (
                  <div className="space-y-4 rounded-2xl border-2 border-teal-200 bg-teal-50/50 p-4 dark:border-teal-800/70 dark:bg-teal-950/35 sm:col-span-2">
                    {legacyLocalBreakBulkNotice && (
                      <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-950 dark:border-amber-700/80 dark:bg-amber-950/50 dark:text-amber-200">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                        <span>
                          Legacy browser-only Break-Bulk settings were detected for this medicine. Review the Pack Cost Price below and click Save Changes to store them in the database.
                        </span>
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-sm font-bold text-slate-800 dark:text-slate-200">
                          Pack Price (GH¢) *
                        </label>
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          value={form.pack_price}
                          onChange={(e) =>
                            setForm({ ...form, pack_price: e.target.value })
                          }
                          placeholder="e.g. 80"
                          className="h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:ring-teal-900"
                          required
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-sm font-bold text-slate-800 dark:text-slate-200">
                          Pack Cost Price (GH¢){' '}
                          {editingMed && !editingMed.break_bulk && editingMed.cost_price > 0 ? (
                            <span className="text-amber-700 dark:text-amber-300">*</span>
                          ) : (
                            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                              (optional)
                            </span>
                          )}
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={form.pack_cost}
                          onChange={(e) =>
                            setForm({ ...form, pack_cost: e.target.value })
                          }
                          placeholder="e.g. 50.00"
                          className="h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:ring-teal-900"
                          required={Boolean(
                            editingMed && !editingMed.break_bulk && editingMed.cost_price > 0
                          )}
                        />
                        <p className="mt-1 text-[11px] font-medium text-slate-600 dark:text-slate-400">
                          {editingMed?.break_bulk
                            ? bulkCalc.tabletCost !== null &&
                              form.pack_cost.trim() !== initialPackCost.trim()
                              ? `Default future cost: ${formatGHS(bulkCalc.tabletCost)}/tablet (existing open & depleted batch acquisition costs remain preserved).`
                              : 'Reference cost for future purchases — existing batch acquisition costs are never overwritten.'
                            : bulkCalc.tabletCost !== null
                              ? `Computed per-tablet cost: ${formatGHS(bulkCalc.tabletCost)} (must match existing open batch cost to convert open stock safely)`
                              : editingMed && !editingMed.break_bulk && editingMed.cost_price > 0
                                ? 'Enter the exact original Pack Cost Price matching open stock so per-tablet conversion is unambiguous.'
                                : 'Wholesale cost for 1 full pack — per-tablet cost is calculated automatically.'}
                        </p>
                      </div>

                      <div>
                        <label className="mb-1 block text-sm font-bold text-slate-800 dark:text-slate-200">
                          Tablets in 1 Pack *
                        </label>
                        <input
                          type="number"
                          min="1"
                          step="1"
                          value={form.tablets_in_pack}
                          onChange={(e) =>
                            setForm({ ...form, tablets_in_pack: e.target.value })
                          }
                          placeholder="e.g. 100"
                          className="h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:ring-teal-900"
                          required
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-sm font-bold text-slate-800 dark:text-slate-200">
                          Strips in 1 Pack *
                        </label>
                        <input
                          type="number"
                          min="1"
                          step="1"
                          value={form.strips_in_pack}
                          onChange={(e) =>
                            setForm({ ...form, strips_in_pack: e.target.value })
                          }
                          placeholder="e.g. 10"
                          className="h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:ring-teal-900"
                          required
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-sm font-bold text-slate-800 dark:text-slate-200">
                          Stock - How many packs do you have? *
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={form.packs_in_stock}
                          onChange={(e) =>
                            setForm({ ...form, packs_in_stock: e.target.value })
                          }
                          placeholder="e.g. 5"
                          className="h-12 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:ring-teal-900"
                          required
                        />
                        {editingMed &&
                          !editingMed.break_bulk &&
                          editingMed.stock_quantity > 0 &&
                          bulkCalc.hasValidPack && (
                            <p
                              className={`mt-1.5 rounded-xl px-3 py-2 text-xs font-semibold ${
                                bulkCalc.hasStock &&
                                bulkCalc.totalTablets !==
                                  editingMed.stock_quantity *
                                    Number(form.tablets_in_pack)
                                  ? 'border border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-700/80 dark:bg-amber-950/50 dark:text-amber-200'
                                  : 'bg-teal-100/70 text-teal-900 dark:bg-teal-900/40 dark:text-teal-200'
                              }`}
                            >
                              {bulkCalc.hasStock &&
                              bulkCalc.totalTablets !==
                                editingMed.stock_quantity *
                                  Number(form.tablets_in_pack)
                                ? `Unit conversion notice: ${editingMed.stock_quantity} recorded pack(s) will first convert across open batches to ${(
                                    editingMed.stock_quantity *
                                    Number(form.tablets_in_pack)
                                  ).toLocaleString('en-GH')} tablets, then record a ${(
                                    bulkCalc.totalTablets -
                                    editingMed.stock_quantity *
                                      Number(form.tablets_in_pack)
                                  ).toLocaleString('en-GH')} tablet reconciliation adjustment to match your entered ${bulkCalc.totalTablets.toLocaleString('en-GH')} tablets.`
                                : `Converting ${editingMed.stock_quantity} existing pack(s) across open batches to ${(
                                    editingMed.stock_quantity *
                                    Number(form.tablets_in_pack)
                                  ).toLocaleString('en-GH')} base tablets (exact acquisition cost preserved; not recorded as a new purchase).`}
                            </p>
                          )}
                      </div>
                    </div>

                    {bulkCalc.nonDivisibleRatio && (
                      <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>
                          Tablets in 1 Pack ({form.tablets_in_pack}) must divide evenly by Strips in 1 Pack ({form.strips_in_pack}) so every strip contains a whole number of tablets.
                        </span>
                      </div>
                    )}

                    {bulkCalc.hasValidPack && (
                      <div className="space-y-2 rounded-2xl bg-white p-4 ring-1 ring-teal-200 dark:bg-slate-900 dark:ring-teal-800/80">
                        <p className="text-base font-extrabold text-slate-900 dark:text-slate-100">
                          System will sell: 1 Strip (
                          {formatTabletsPerStrip(bulkCalc.tabletsPerStrip)}{' '}
                          tablets) ={' '}
                          <span className="text-teal-700 dark:text-teal-300">
                            {formatShortGHS(bulkCalc.stripPrice)}
                          </span>{' '}
                          | 1 Tablet ={' '}
                          <span className="text-teal-700 dark:text-teal-300">
                            {formatShortGHS(bulkCalc.tabletPrice)}
                          </span>
                        </p>
                        {bulkCalc.hasStock && (
                          <p className="text-sm font-bold text-slate-700 dark:text-slate-300">
                            Total stock:{' '}
                            <span className="text-teal-800 dark:text-teal-300">
                              {bulkCalc.totalTablets.toLocaleString('en-GH')}{' '}
                              tablets
                            </span>
                            {looseTablets > 0 && (
                              <span className="ml-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                                (includes {looseTablets} loose)
                              </span>
                            )}
                          </p>
                        )}

                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={handleToggleCustomPrices}
                            className="text-sm font-bold text-sky-700 underline underline-offset-2 hover:text-sky-900 dark:text-sky-400 dark:hover:text-sky-300"
                          >
                            {showCustomPrices
                              ? 'Use auto prices'
                              : 'Change prices'}
                          </button>
                        </div>

                        {showCustomPrices && (
                          <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-2">
                            <div>
                              <label className="mb-1 block text-xs font-bold text-slate-700 dark:text-slate-300">
                                Strip Price (GH¢)
                              </label>
                              <input
                                type="number"
                                min="0.01"
                                step="0.01"
                                value={form.custom_strip_price}
                                onChange={(e) =>
                                  setForm({
                                    ...form,
                                    custom_strip_price: e.target.value,
                                  })
                                }
                                className="h-12 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-base font-bold text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                              />
                            </div>
                            <div>
                              <label className="mb-1 block text-xs font-bold text-slate-700 dark:text-slate-300">
                                Tablet Price (GH¢)
                              </label>
                              <input
                                type="number"
                                min="0.01"
                                step="0.01"
                                value={form.custom_tablet_price}
                                onChange={(e) =>
                                  setForm({
                                    ...form,
                                    custom_tablet_price: e.target.value,
                                  })
                                }
                                className="h-12 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-base font-bold text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    {editingMed?.break_bulk && editingMed.stock_quantity > 0 && (
                      <div className="sm:col-span-2 flex items-start gap-2 rounded-2xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-950 dark:border-amber-700/80 dark:bg-amber-950/50 dark:text-amber-200">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                        <span>
                          Break-Bulk cannot be disabled while{' '}
                          <span className="font-extrabold">
                            {editingMed.stock_quantity} tablet(s)
                          </span>{' '}
                          remain in open stock. Sell or adjust remaining stock to 0 first so existing tablets are not silently reinterpreted as ordinary packs/items.
                        </span>
                      </div>
                    )}
                    <div>
                      <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                        Stock Quantity *
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        value={form.stock_quantity}
                        onChange={(e) =>
                          setForm({ ...form, stock_quantity: e.target.value })
                        }
                        placeholder="e.g. 25"
                        className="h-12 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                        required
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                        Selling Price (GH¢) *
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={form.selling_price}
                        onChange={(e) =>
                          setForm({ ...form, selling_price: e.target.value })
                        }
                        placeholder="e.g. 15.00"
                        className="h-12 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                        required
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                        Cost Price (GH¢) *
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={form.cost_price}
                        onChange={(e) =>
                          setForm({ ...form, cost_price: e.target.value })
                        }
                        placeholder="e.g. 9.50"
                        className="h-12 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                        required
                      />
                    </div>
                  </>
                )}

                {(() => {
                  const lockBatchFields = shouldLockBatchFields(
                    Boolean(editingMed),
                    batchStatus
                  );
                  const batchInputClass = lockBatchFields
                    ? 'h-12 w-full cursor-not-allowed rounded-xl border border-slate-200 bg-slate-100 px-3.5 text-base text-slate-500 outline-none dark:border-slate-700/80 dark:bg-slate-800/60 dark:text-slate-400'
                    : 'h-12 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900';
                  return (
                    <>
                      <div>
                        <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                          Batch Number *
                        </label>
                        <input
                          type="text"
                          value={form.batch_number}
                          readOnly={lockBatchFields}
                          aria-readonly={lockBatchFields}
                          onChange={(e) => {
                            if (lockBatchFields) return;
                            setForm({ ...form, batch_number: e.target.value });
                          }}
                          placeholder="e.g. BN-PX401"
                          className={batchInputClass}
                          required
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                          Expiry Date *
                        </label>
                        <input
                          type="date"
                          value={form.expiry_date}
                          readOnly={lockBatchFields}
                          aria-readonly={lockBatchFields}
                          onChange={(e) => {
                            if (lockBatchFields) return;
                            setForm({ ...form, expiry_date: e.target.value });
                          }}
                          className={batchInputClass}
                          required
                        />
                      </div>

                      {lockBatchFields && (
                        <p className="sm:col-span-2 -mt-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-300">
                          {batchStatus === 'detected' ? (
                            <>
                              Batch number and expiry date are read-only because this medicine is tracked by batch. To add a new batch or expiry date, use <span className="font-bold text-teal-700 dark:text-teal-300">Restock</span>.
                            </>
                          ) : (
                            <>
                              Batch number and expiry date are locked while batch status is being verified. To add a new batch or expiry date, use <span className="font-bold text-teal-700 dark:text-teal-300">Restock</span> or refresh and try again.
                            </>
                          )}
                        </p>
                      )}
                    </>
                  );
                })()}

                <div className="sm:col-span-2">
                  <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                    Supplier
                  </label>
                  <select
                    value={form.supplier_id}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      const match = suppliers.find((s) => s.id === nextId);
                      setForm({
                        ...form,
                        supplier_id: nextId,
                        supplier_name: match ? match.name : '',
                      });
                    }}
                    className="h-12 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                  >
                    <option value="">-- Select Supplier (optional) --</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <p className="mb-1.5 text-sm font-bold text-slate-700 dark:text-slate-300">
                    Requires Prescription?
                  </p>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() =>
                        setForm({ ...form, requires_prescription: false })
                      }
                      className={`min-h-13 rounded-2xl border-2 text-base font-extrabold transition ${
                        !form.requires_prescription
                          ? 'border-teal-700 bg-teal-700 text-white dark:border-teal-500 dark:bg-teal-600'
                          : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      No (Over the Counter)
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setForm({ ...form, requires_prescription: true })
                      }
                      className={`min-h-13 rounded-2xl border-2 text-base font-extrabold transition ${
                        form.requires_prescription
                          ? 'border-sky-600 bg-sky-600 text-white dark:border-sky-500 dark:bg-sky-600'
                          : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                      }`}
                    >
                      Yes (Prescription Rx)
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2.5 pt-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="min-h-13 rounded-2xl border border-slate-300 bg-white px-4 text-base font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex min-h-13 items-center justify-center gap-2 rounded-2xl bg-teal-700 px-4 text-base font-extrabold text-white shadow-sm hover:bg-teal-800 disabled:opacity-60 dark:bg-teal-600 dark:hover:bg-teal-500"
                >
                  {saving && <Loader2 className="h-5 w-5 animate-spin" />}
                  {editingMed ? 'Save Changes' : 'Add Medicine'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* QUICK RESTOCK MODAL */}
      {restockMed && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="restock-modal-title"
          onClick={() => {
            if (!restockSaving) setRestockMed(null);
          }}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl dark:border dark:border-slate-700 dark:bg-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between bg-teal-700 px-5 py-4 text-white dark:bg-teal-800">
              <div className="flex items-center gap-2.5">
                <PackagePlus className="h-6 w-6 text-teal-200" />
                <div>
                  <h2 id="restock-modal-title" className="text-lg font-extrabold leading-tight">
                    Quick Restock
                  </h2>
                  <p className="text-xs text-teal-100">
                    {restockMed.name}
                    {restockMed.strength ? ` ${restockMed.strength}` : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={restockSaving}
                onClick={() => setRestockMed(null)}
                className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/15 hover:bg-white/25"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmRestock} className="space-y-4 p-5">
              {/* Current Stock Summary */}
              <div className="flex items-center justify-between rounded-2xl bg-slate-50 px-4 py-3 ring-1 ring-slate-200/80 dark:bg-slate-800/70 dark:ring-slate-700">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Current Stock
                </span>
                <span className="text-base font-extrabold text-slate-900 tabular-nums dark:text-slate-100">
                  {formatStockDisplay(restockMed, restockBulkConfig)}
                </span>
              </div>

              {/* Expiring Batch Safety Warning */}
              {restockMed.stock_quantity > 0 &&
                getExpiryStatus(restockMed.expiry_date) !== 'ok' && (
                  <div className="flex items-start gap-2 rounded-2xl border border-orange-200 bg-orange-50 px-3.5 py-2.5 text-xs font-semibold text-orange-900 dark:border-orange-800/70 dark:bg-orange-950/45 dark:text-orange-200">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-orange-600 dark:text-orange-400" />
                    <span>
                      Current stock ({restockMed.stock_quantity}) expires{' '}
                      <span className="font-extrabold">
                        {formatDate(restockMed.expiry_date)}
                      </span>
                      . Avoid changing the expiry date until that old batch is sold or removed.
                    </span>
                  </div>
                )}

              {restockError && (
                <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
                  {restockError}
                </div>
              )}

              <div>
                <label
                  htmlFor="restock-qty"
                  className="mb-1.5 block text-sm font-bold text-slate-700 dark:text-slate-300"
                >
                  {restockBulkConfig
                    ? `How many packs arrived? (${restockBulkConfig.tabletsInPack} tabs/pack)`
                    : 'How many units arrived?'}
                </label>
                <input
                  id="restock-qty"
                  type="number"
                  min="1"
                  step="1"
                  value={restockQty}
                  onChange={(e) => {
                    setRestockQty(e.target.value);
                    if (restockError) setRestockError('');
                  }}
                  placeholder={restockBulkConfig ? 'e.g. 5' : 'e.g. 20'}
                  className="h-13 w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 text-lg font-extrabold text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                  autoFocus
                  required
                />
                <div className="mt-2 flex flex-wrap gap-2">
                  {(restockBulkConfig ? [1, 2, 5, 10] : [10, 20, 50, 100]).map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => setRestockQty(String(chip))}
                      className="min-h-9 rounded-xl bg-teal-50 px-3 text-xs font-extrabold text-teal-800 ring-1 ring-teal-200/80 transition hover:bg-teal-100 dark:bg-teal-950/60 dark:text-teal-300 dark:ring-teal-800/70"
                    >
                      +{chip} {restockBulkConfig ? (chip === 1 ? 'pack' : 'packs') : ''}
                    </button>
                  ))}
                </div>
              </div>

              {restockAddedUnits > 0 && (
                <div className="flex items-center justify-between rounded-2xl border border-teal-200 bg-teal-50/80 px-4 py-2.5 text-sm font-bold text-teal-900 dark:border-teal-800/70 dark:bg-teal-950/50 dark:text-teal-200">
                  <span>New Total Stock</span>
                  <span className="text-base font-extrabold tabular-nums">
                    {restockMed.stock_quantity} + {restockAddedUnits} = {restockNewTotal}
                    {restockBulkConfig ? ' tabs' : ''}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="restock-batch"
                    className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                  >
                    Batch Number
                  </label>
                  <input
                    id="restock-batch"
                    type="text"
                    value={restockBatch}
                    onChange={(e) => setRestockBatch(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm font-semibold text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                    required
                  />
                </div>
                <div>
                  <label
                    htmlFor="restock-expiry"
                    className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                  >
                    Expiry Date
                  </label>
                  <input
                    id="restock-expiry"
                    type="date"
                    value={restockExpiry}
                    onChange={(e) => setRestockExpiry(e.target.value)}
                    className="h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm font-semibold text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={restockSaving}
                  onClick={() => setRestockMed(null)}
                  className="min-h-12 rounded-2xl border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={restockSaving}
                  className="flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-teal-700 font-extrabold text-white shadow-sm hover:bg-teal-800 disabled:opacity-60 dark:bg-teal-600 dark:hover:bg-teal-500"
                >
                  {restockSaving && <Loader2 className="h-4 w-4 animate-spin" />}
                  Update Stock
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ADJUST STOCK MODAL (Manual Adjustment / Damaged / Expired / Return) */}
      {adjustMed && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="adjust-modal-title"
          onClick={() => {
            if (!adjustSaving) setAdjustMed(null);
          }}
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl dark:border dark:border-slate-700 dark:bg-slate-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between bg-teal-700 px-5 py-4 text-white dark:bg-teal-800">
              <div className="flex items-center gap-2.5">
                <SlidersHorizontal className="h-5 w-5 text-teal-200" />
                <div>
                  <h2 id="adjust-modal-title" className="text-lg font-extrabold leading-tight">
                    Adjust Stock
                  </h2>
                  <p className="text-xs text-teal-100">
                    {adjustMed.name} • Batch {adjustMed.batch_number}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={adjustSaving}
                onClick={() => setAdjustMed(null)}
                className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/15 hover:bg-white/25"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmAdjust} noValidate className="space-y-4 p-5">
              <div className="flex items-center justify-between rounded-2xl bg-slate-50 px-4 py-3 ring-1 ring-slate-200/80 dark:bg-slate-800/70 dark:ring-slate-700">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Current Stock
                </span>
                <span className="text-base font-extrabold text-slate-900 tabular-nums dark:text-slate-100">
                  {adjustMed.stock_quantity}
                </span>
              </div>

              {adjustError && (
                <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
                  {adjustError}
                </div>
              )}

              <div>
                <label
                  htmlFor="adjust-type"
                  className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                >
                  Movement Type
                </label>
                <select
                  id="adjust-type"
                  value={adjustType}
                  onChange={(e) => {
                    const next = e.target.value as AdjustModalType;
                    setAdjustType(next);
                    if (next === 'stock_received' || next === 'customer_return') {
                      setAdjustDirection('add');
                    } else if (next === 'damaged' || next === 'expired') {
                      setAdjustDirection('remove');
                    }
                    setAdjustError('');
                  }}
                  className="h-12 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm font-bold text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                >
                  <option value="manual_adjustment">Manual Stock Adjustment</option>
                  <option value="damaged">Damaged Stock (Remove)</option>
                  <option value="expired">Expired Stock (Remove)</option>
                  <option value="customer_return">Customer Return (Add)</option>
                  <option value="stock_received">Stock Received (Add)</option>
                </select>
              </div>

              {adjustType === 'manual_adjustment' && (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setAdjustDirection('add')}
                    className={`min-h-11 rounded-xl border-2 text-sm font-extrabold transition ${
                      adjustDirection === 'add'
                        ? 'border-emerald-600 bg-emerald-600 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                    }`}
                  >
                    + Add Stock
                  </button>
                  <button
                    type="button"
                    onClick={() => setAdjustDirection('remove')}
                    className={`min-h-11 rounded-xl border-2 text-sm font-extrabold transition ${
                      adjustDirection === 'remove'
                        ? 'border-red-600 bg-red-600 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                    }`}
                  >
                    − Remove Stock
                  </button>
                </div>
              )}

              <div>
                <label
                  htmlFor="adjust-qty"
                  className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                >
                  Quantity
                </label>
                <input
                  id="adjust-qty"
                  type="number"
                  min="1"
                  step="1"
                  value={adjustQty}
                  onChange={(e) => {
                    setAdjustQty(e.target.value);
                    if (adjustError) setAdjustError('');
                  }}
                  placeholder="e.g. 5"
                  className="h-12 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-lg font-extrabold text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                  required
                />
              </div>

              {adjustSignedDelta !== 0 && (
                <div
                  className={`flex items-center justify-between rounded-2xl border px-4 py-2.5 text-sm font-bold tabular-nums ${
                    adjustMed.stock_quantity + adjustSignedDelta < 0
                      ? 'border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/60 dark:text-red-300'
                      : 'border-teal-200 bg-teal-50/80 text-teal-900 dark:border-teal-800/70 dark:bg-teal-950/50 dark:text-teal-200'
                  }`}
                >
                  <span>Balance Preview</span>
                  <span className="font-extrabold">
                    {adjustMed.stock_quantity}{' '}
                    {adjustSignedDelta > 0 ? `+ ${adjustSignedDelta}` : `− ${Math.abs(adjustSignedDelta)}`}{' '}
                    = {adjustMed.stock_quantity + adjustSignedDelta}
                  </span>
                </div>
              )}

              <div>
                <label
                  htmlFor="adjust-reason"
                  className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                >
                  Reason <span className="text-red-600 dark:text-red-400">*</span>
                </label>
                <input
                  id="adjust-reason"
                  type="text"
                  value={adjustReason}
                  onChange={(e) => {
                    setAdjustReason(e.target.value);
                    if (adjustError) setAdjustError('');
                  }}
                  placeholder="e.g. Shelf count correction, broken bottle"
                  className="h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm font-medium text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                  aria-required="true"
                  required
                />
              </div>

              <div>
                <label
                  htmlFor="adjust-notes"
                  className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"
                >
                  Notes (optional)
                </label>
                <input
                  id="adjust-notes"
                  type="text"
                  value={adjustNotes}
                  onChange={(e) => setAdjustNotes(e.target.value)}
                  placeholder="Optional reference or details"
                  className="h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm font-medium text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={adjustSaving}
                  onClick={() => setAdjustMed(null)}
                  className="min-h-12 rounded-2xl border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={adjustSaving}
                  className="flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-teal-700 font-extrabold text-white shadow-sm hover:bg-teal-800 disabled:opacity-60 dark:bg-teal-600 dark:hover:bg-teal-500"
                >
                  {adjustSaving && <Loader2 className="h-4 w-4 animate-spin" />}
                  Save Adjustment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* RECEIPT MODAL OPENED FROM STOCK HISTORY */}
      {receiptSale && (
        <ReceiptModal
          sale={receiptSale}
          profile={profile}
          patients={patients}
          onClose={() => setReceiptSale(null)}
          onSaleVoided={async (updated) => {
            setReceiptSale(updated);
            setHistoryRefreshKey((k) => k + 1);
            await onRefresh();
          }}
          title="Related Sale Receipt"
        />
      )}

      {/* ARCHIVE / DELETE CONFIRMATION MODAL */}
      {deletingMed && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs"
          role="alertdialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-3xl bg-white p-6 text-center shadow-2xl dark:border dark:border-slate-700 dark:bg-slate-900">
            <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-amber-100 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300">
              <Archive className="h-7 w-7" />
            </div>
            <h2 className="text-xl font-extrabold text-slate-900 dark:text-slate-100">
              Archive Medicine?
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              Hide <span className="font-bold text-slate-900 dark:text-slate-100">{deletingMed.name}</span>{' '}
              (Batch {deletingMed.batch_number}) from POS while keeping all sales, receipts, batches, and stock history intact. You can restore it anytime.
            </p>
            <input
              type="text"
              value={archiveReason}
              onChange={(e) => setArchiveReason(e.target.value)}
              placeholder="Reason (optional, e.g. Discontinued)"
              className="mt-3 h-11 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm text-slate-900 outline-none transition focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
            />
            {deleteError && (
              <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-left text-xs font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
                {deleteError}
              </div>
            )}
            <div className="mt-5 grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={archiving || deleting}
                onClick={() => setDeletingMed(null)}
                className="min-h-12 rounded-2xl border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={archiving || deleting}
                onClick={() => void handleConfirmArchive()}
                className="flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-teal-700 font-extrabold text-white hover:bg-teal-800 disabled:opacity-60 dark:bg-teal-600 dark:hover:bg-teal-500"
              >
                {archiving && <Loader2 className="h-4 w-4 animate-spin" />}
                Archive
              </button>
            </div>
            <button
              type="button"
              disabled={
                archiving ||
                deleting ||
                deleteCheck.loading ||
                !deleteCheck.allowed ||
                !canAttemptPermanentDelete(batchStatus, deletingMed.stock_quantity)
              }
              onClick={() => void handleConfirmDelete()}
              className="mt-3 inline-flex items-center justify-center gap-1.5 text-xs font-bold text-red-600 underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:no-underline disabled:opacity-50 dark:text-red-400"
            >
              {deleting || deleteCheck.loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
              Delete permanently (only if unused 0-stock)
            </button>
            {!deleteCheck.loading && !deleteCheck.allowed && deleteCheck.reason && (
              <p className="mt-1.5 text-[11px] font-medium leading-snug text-slate-500 dark:text-slate-400">
                {deleteCheck.reason}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
