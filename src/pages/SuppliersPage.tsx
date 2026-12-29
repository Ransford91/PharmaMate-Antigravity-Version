import { useState, type FormEvent } from 'react';
import {
  Plus,
  MessageCircle,
  MapPin,
  Phone,
  Truck,
  Pencil,
  Trash2,
  X,
  Loader2,
} from 'lucide-react';
import {
  buildSupplierRestockWhatsAppText,
  buildWhatsAppUrl,
  isLowStock,
} from '../lib/format';
import { useNotifications } from '../context/NotificationContext';
import { addSupplier, deleteSupplier, updateSupplier } from '../lib/store';
import type { Medicine, PharmacyProfile, Supplier } from '../types';

interface SuppliersPageProps {
  profile: PharmacyProfile;
  suppliers: Supplier[];
  medicines: Medicine[];
  onRefresh: () => Promise<void>;
}

export function SuppliersPage({
  profile,
  suppliers,
  medicines,
  onRefresh,
}: SuppliersPageProps) {
  const notify = useNotifications();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Supplier | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [location, setLocation] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<Supplier | null>(null);
  const [deleteError, setDeleteError] = useState('');

  const openAdd = () => {
    setEditing(null);
    setName('');
    setPhone('');
    setLocation('');
    setError('');
    setFormOpen(true);
  };

  const openEdit = (supplier: Supplier) => {
    setEditing(supplier);
    setName(supplier.name);
    setPhone(supplier.phone);
    setLocation(supplier.location);
    setError('');
    setFormOpen(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError('');
    if (!name.trim()) return setError('Supplier Name is required.');
    if (!phone.trim()) return setError('Phone Number is required.');

    const isEditing = Boolean(editing);
    const cleanName = name.trim();
    setSaving(true);
    try {
      if (editing) {
        await updateSupplier(editing.id, { name, phone, location });
      } else {
        await addSupplier({ name, phone, location });
      }
      setFormOpen(false);
      await onRefresh();
      notify.success(
        isEditing ? 'Supplier updated successfully!' : 'Supplier added successfully!',
        isEditing
          ? `${cleanName} details have been updated.`
          : `${cleanName} has been added to your suppliers.`
      );
    } catch (err) {
      const classified = notify.notifyError(
        isEditing ? 'Update supplier' : 'Add supplier',
        err
      );
      setError(classified.message);
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleting || saving) return;
    const targetName = deleting.name;
    setSaving(true);
    setDeleteError('');
    try {
      await deleteSupplier(deleting.id);
      setDeleting(null);
      await onRefresh();
      notify.success(
        'Supplier deleted successfully!',
        `${targetName} was removed from your suppliers.`
      );
    } catch (err) {
      const classified = notify.notifyError('Delete supplier', err);
      setDeleteError(classified.message);
    } finally {
      setSaving(false);
    }
  };

  const handleWhatsAppRestock = (supplier: Supplier) => {
    const lowStockForSupplier = medicines.filter(
      (m) =>
        isLowStock(m.stock_quantity) &&
        (m.supplier_id === supplier.id ||
          m.supplier_name.toLowerCase() === supplier.name.toLowerCase())
    );
    const message = buildSupplierRestockWhatsAppText(
      supplier,
      profile,
      lowStockForSupplier
    );
    const url = buildWhatsAppUrl(message, supplier.phone);
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
            Suppliers
          </h1>
          <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
            Tap WhatsApp on any supplier to request a restock
          </p>
        </div>
        <button
          type="button"
          onClick={openAdd}
          className="flex min-h-14 items-center justify-center gap-2 rounded-2xl bg-teal-700 px-6 py-3 text-base font-extrabold text-white shadow-lg shadow-teal-700/20 transition hover:bg-teal-800 active:scale-[0.99] dark:bg-teal-600 dark:hover:bg-teal-500"
        >
          <Plus className="h-5 w-5" />
          Add Supplier
        </button>
      </div>

      {suppliers.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border border-slate-200 bg-white px-6 py-16 text-center dark:border-slate-800 dark:bg-slate-900">
          <Truck className="mb-3 h-10 w-10 text-slate-300 dark:text-slate-600" />
          <p className="text-lg font-bold text-slate-700 dark:text-slate-200">
            No suppliers added yet
          </p>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Add your drug suppliers so you can message them quickly on WhatsApp.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {suppliers.map((supplier) => {
            const lowCount = medicines.filter(
              (m) =>
                isLowStock(m.stock_quantity) &&
                (m.supplier_id === supplier.id ||
                  m.supplier_name.toLowerCase() === supplier.name.toLowerCase())
            ).length;

            return (
              <div
                key={supplier.id}
                className="flex flex-col justify-between rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-sky-50 text-sky-700 dark:bg-sky-950/70 dark:text-sky-300">
                        <Truck className="h-6 w-6" />
                      </div>
                      <div>
                        <h3 className="text-lg font-extrabold text-slate-900 dark:text-slate-100">
                          {supplier.name}
                        </h3>
                        {lowCount > 0 && (
                          <span className="mt-0.5 inline-block rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-bold text-red-700 dark:bg-red-950/70 dark:text-red-300">
                            {lowCount} low stock {lowCount === 1 ? 'item' : 'items'}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 space-y-2 text-sm text-slate-600 dark:text-slate-400">
                    <p className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-200">
                      <Phone className="h-4 w-4 text-teal-700 dark:text-teal-400" />
                      {supplier.phone}
                    </p>
                    <p className="flex items-center gap-2 font-medium">
                      <MapPin className="h-4 w-4 text-teal-700 dark:text-teal-400" />
                      {supplier.location || 'Location not set'}
                    </p>
                  </div>
                </div>

                <div className="mt-5 space-y-2">
                  <button
                    type="button"
                    onClick={() => handleWhatsAppRestock(supplier)}
                    className="flex min-h-13 w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-base font-extrabold text-white shadow-sm transition hover:bg-emerald-700 active:scale-[0.99]"
                  >
                    <MessageCircle className="h-5 w-5" />
                    WhatsApp for Restock
                  </button>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => openEdit(supplier)}
                      className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                    >
                      <Pencil className="h-4 w-4" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteError('');
                        setDeleting(supplier);
                      }}
                      className="flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-red-50 text-sm font-bold text-red-700 hover:bg-red-100 dark:border-red-800/70 dark:bg-red-950/50 dark:text-red-300 dark:hover:bg-red-950/80"
                    >
                      <Trash2 className="h-4 w-4" />
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add / Edit Modal */}
      {formOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl dark:border dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between bg-teal-700 px-5 py-4 text-white dark:bg-teal-800">
              <h2 className="text-xl font-extrabold">
                {editing ? 'Edit Supplier' : 'Add Supplier'}
              </h2>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/15 hover:bg-white/25"
                aria-label="Close"
              >
                <X className="h-6 w-6" />
              </button>
            </div>

            <form onSubmit={handleSave} className="space-y-4 p-5">
              {error && (
                <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
                  {error}
                </div>
              )}

              <div>
                <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                  Supplier Name *
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Ernest Chemists Ltd"
                  className="h-13 w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                  required
                />
              </div>

              <div>
                <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                  Phone Number (WhatsApp) *
                </label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="e.g. 0244112233"
                  className="h-13 w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                  required
                />
              </div>

              <div>
                <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                  Location
                </label>
                <input
                  type="text"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="e.g. Ring Road Central, Accra"
                  className="h-13 w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="min-h-13 rounded-2xl border border-slate-300 bg-white font-bold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex min-h-13 items-center justify-center gap-2 rounded-2xl bg-teal-700 font-extrabold text-white hover:bg-teal-800 disabled:opacity-60 dark:bg-teal-600 dark:hover:bg-teal-500"
                >
                  {saving && <Loader2 className="h-5 w-5 animate-spin" />}
                  {editing ? 'Save' : 'Add Supplier'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation */}
      {deleting && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs"
          role="alertdialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-3xl bg-white p-6 text-center shadow-2xl dark:border dark:border-slate-700 dark:bg-slate-900">
            <h2 className="text-xl font-extrabold text-slate-900 dark:text-slate-100">
              Delete Supplier?
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              Remove <span className="font-bold text-slate-900 dark:text-slate-100">{deleting.name}</span> from your supplier list?
            </p>
            {deleteError && (
              <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
                {deleteError}
              </div>
            )}
            <div className="mt-5 grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={saving}
                onClick={() => setDeleting(null)}
                className="min-h-12 rounded-2xl border border-slate-300 font-bold text-slate-700 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleConfirmDelete()}
                className="flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-red-600 font-extrabold text-white hover:bg-red-700 disabled:opacity-60"
              >
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
