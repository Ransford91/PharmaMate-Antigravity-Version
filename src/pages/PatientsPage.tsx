import { useMemo, useState, type FormEvent } from 'react';
import {
  Plus,
  Users,
  Phone,
  Wallet,
  CheckCircle2,
  X,
  Loader2,
  Banknote,
  Pencil,
} from 'lucide-react';
import { useNotifications } from '../context/NotificationContext';
import { formatDateTime, formatGHS } from '../lib/format';
import { parsePaymentAmount, roundCurrency } from '../lib/checkoutPayment';
import {
  addPatient,
  createMovementIdempotencyKey,
  recordPatientPayment,
  updatePatient,
} from '../lib/store';
import type { Patient, Sale } from '../types';

interface PatientsPageProps {
  patients: Patient[];
  sales: Sale[];
  onRefresh: () => Promise<void>;
}

export function PatientsPage({ patients, sales, onRefresh }: PatientsPageProps) {
  const notify = useNotifications();
  const [filter, setFilter] = useState<'all' | 'owing'>('all');

  const [formOpen, setFormOpen] = useState(false);
  const [editingPatient, setEditingPatient] = useState<Patient | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const [payingPatient, setPayingPatient] = useState<Patient | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payIdemKey, setPayIdemKey] = useState('');
  const [payError, setPayError] = useState('');

  const owingPatients = useMemo(
    () => patients.filter((p) => p.amount_owed > 0),
    [patients]
  );

  const totalCreditOwed = useMemo(
    () => owingPatients.reduce((sum, p) => sum + p.amount_owed, 0),
    [owingPatients]
  );

  const displayed = filter === 'owing' ? owingPatients : patients;

  const openAddPatient = () => {
    setEditingPatient(null);
    setName('');
    setPhone('');
    setError('');
    setFormOpen(true);
  };

  const openEditPatient = (patient: Patient) => {
    setEditingPatient(patient);
    setName(patient.name);
    setPhone(patient.phone);
    setError('');
    setFormOpen(true);
  };

  const handleSavePatient = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError('');
    if (!name.trim()) return setError('Patient Name is required.');

    const isEditing = Boolean(editingPatient);
    const cleanName = name.trim();
    setSaving(true);
    try {
      if (editingPatient) {
        await updatePatient(editingPatient.id, { name, phone });
      } else {
        await addPatient({ name, phone });
      }
      setName('');
      setPhone('');
      setEditingPatient(null);
      setFormOpen(false);
      await onRefresh();
      notify.success(
        isEditing ? 'Patient updated successfully!' : 'Patient added successfully!',
        isEditing
          ? `${cleanName} details have been updated.`
          : `${cleanName} has been added to your customers.`
      );
    } catch (err) {
      const classified = notify.notifyError(
        isEditing ? 'Update patient' : 'Add patient',
        err
      );
      setError(classified.message);
    } finally {
      setSaving(false);
    }
  };

  const openPayModal = (patient: Patient) => {
    setPayingPatient(patient);
    setPayAmount(patient.amount_owed.toFixed(2));
    setPayIdemKey(createMovementIdempotencyKey('repay'));
    setPayError('');
  };

  const handleRecordPayment = async (e: FormEvent) => {
    e.preventDefault();
    if (!payingPatient || saving) return;
    setPayError('');

    const amount = parsePaymentAmount(payAmount);
    if (amount === null || amount <= 0) {
      return setPayError('Please enter a valid amount greater than 0 (up to 2 decimal places).');
    }
    if (amount > roundCurrency(payingPatient.amount_owed)) {
      return setPayError(
        `Payment amount (${formatGHS(amount)}) cannot exceed outstanding balance (${formatGHS(payingPatient.amount_owed)}).`
      );
    }

    const patientName = payingPatient.name;
    setSaving(true);
    try {
      const remaining = await recordPatientPayment(
        payingPatient.id,
        amount,
        payIdemKey || createMovementIdempotencyKey('repay')
      );
      setPayingPatient(null);
      setPayAmount('');
      setPayIdemKey('');
      await onRefresh();
      notify.success(
        'Payment recorded successfully!',
        remaining > 0
          ? `${formatGHS(amount)} received from ${patientName}. Remaining balance: ${formatGHS(remaining)}.`
          : `${formatGHS(amount)} received from ${patientName}. Credit balance cleared.`
      );
    } catch (err) {
      const classified = notify.notifyError('Record payment', err);
      setPayError(classified.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
            Customers / Patients
          </h1>
          <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
            Save customer contacts and track who owes credit
          </p>
        </div>
        <button
          type="button"
          onClick={openAddPatient}
          className="flex min-h-14 items-center justify-center gap-2 rounded-2xl bg-teal-700 px-6 py-3 text-base font-extrabold text-white shadow-lg shadow-teal-700/20 transition hover:bg-teal-800 active:scale-[0.99] dark:bg-teal-600 dark:hover:bg-teal-500"
        >
          <Plus className="h-5 w-5" />
          Add Patient
        </button>
      </div>

      {/* Outstanding Credit Summary */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-3xl border-2 border-orange-200 bg-orange-50 p-5 dark:border-orange-800/70 dark:bg-orange-950/40">
        <div className="flex items-center gap-3.5">
          <div className="flex h-13 w-13 items-center justify-center rounded-2xl bg-orange-500 text-white shadow-sm">
            <Wallet className="h-7 w-7" />
          </div>
          <div>
            <p className="text-sm font-bold text-orange-800 dark:text-orange-300">
              Total Credit Owed to You
            </p>
            <p className="text-3xl font-extrabold text-orange-700 dark:text-orange-400">
              {formatGHS(totalCreditOwed)}
            </p>
          </div>
        </div>
        <span className="rounded-full bg-white px-4 py-1.5 text-sm font-extrabold text-orange-800 ring-1 ring-orange-200 dark:bg-slate-900 dark:text-orange-300 dark:ring-orange-800/70">
          {owingPatients.length}{' '}
          {owingPatients.length === 1 ? 'patient owes' : 'patients owe'}
        </span>
      </div>

      {/* Filter Pills */}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => setFilter('all')}
          className={`min-h-11 rounded-2xl px-4 text-sm font-bold transition ${
            filter === 'all'
              ? 'bg-slate-900 text-white dark:bg-teal-600'
              : 'bg-white text-slate-700 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700'
          }`}
        >
          All Patients ({patients.length})
        </button>
        <button
          type="button"
          onClick={() => setFilter('owing')}
          className={`min-h-11 rounded-2xl px-4 text-sm font-bold transition ${
            filter === 'owing'
              ? 'bg-orange-500 text-white'
              : 'bg-orange-50 text-orange-800 ring-1 ring-orange-200 dark:bg-orange-950/50 dark:text-orange-300 dark:ring-orange-800/70'
          }`}
        >
          Owes Credit ({owingPatients.length})
        </button>
      </div>

      {/* Patients List */}
      {displayed.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-3xl border border-slate-200 bg-white px-6 py-16 text-center dark:border-slate-800 dark:bg-slate-900">
          <Users className="mb-3 h-10 w-10 text-slate-300 dark:text-slate-600" />
          <p className="text-lg font-bold text-slate-700 dark:text-slate-200">
            {filter === 'owing'
              ? 'No one owes credit right now!'
              : 'No patients added yet'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {displayed.map((patient) => {
            const creditSales = sales.filter(
              (s) =>
                s.patient_id === patient.id &&
                s.is_credit &&
                s.status !== 'voided' &&
                s.credit_paid < s.total_amount
            );
            const owes = patient.amount_owed > 0;

            return (
              <div
                key={patient.id}
                className={`rounded-3xl border-2 bg-white p-5 shadow-sm dark:bg-slate-900 ${
                  owes
                    ? 'border-orange-300 dark:border-orange-700/80'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-lg font-extrabold text-slate-900 dark:text-slate-100">
                      {patient.name}
                    </h3>
                    <p className="mt-1 flex items-center gap-1.5 text-sm font-medium text-slate-500 dark:text-slate-400">
                      <Phone className="h-4 w-4 text-teal-700 dark:text-teal-400" />
                      {patient.phone || 'No phone number'}
                    </p>
                  </div>

                  {owes ? (
                    <div className="text-right">
                      <p className="text-xs font-bold uppercase text-orange-700 dark:text-orange-400">
                        Owes
                      </p>
                      <p className="text-xl font-extrabold text-red-600 dark:text-red-400">
                        {formatGHS(patient.amount_owed)}
                      </p>
                    </div>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300">
                      <CheckCircle2 className="h-4 w-4" />
                      Paid up
                    </span>
                  )}
                </div>

                {creditSales.length > 0 && (
                  <div className="mt-3 space-y-1.5 rounded-2xl bg-orange-50/70 p-3 dark:bg-orange-950/40">
                    <p className="text-xs font-bold uppercase text-orange-900 dark:text-orange-300">
                      Unpaid Credit Sales
                    </p>
                    {creditSales.map((s) => (
                      <div
                        key={s.id}
                        className="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-300"
                      >
                        <span>
                          {formatDateTime(s.created_at)} ({s.receipt_number})
                        </span>
                        <span className="font-extrabold text-red-700 dark:text-red-400">
                          {formatGHS(s.total_amount - s.credit_paid)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="mt-4 flex flex-wrap gap-2">
                  {owes && (
                    <button
                      type="button"
                      onClick={() => openPayModal(patient)}
                      className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-2xl bg-teal-700 px-4 text-sm font-extrabold text-white shadow-sm transition hover:bg-teal-800 active:scale-[0.99] dark:bg-teal-600 dark:hover:bg-teal-500"
                    >
                      <Banknote className="h-5 w-5" />
                      Record Payment
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openEditPatient(patient)}
                    className={`flex min-h-12 items-center justify-center gap-1.5 rounded-2xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 ${
                      owes ? 'shrink-0' : 'w-full'
                    }`}
                  >
                    <Pencil className="h-4 w-4" />
                    Edit
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add / Edit Patient Modal */}
      {formOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl dark:border dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between bg-teal-700 px-5 py-4 text-white dark:bg-teal-800">
              <h2 className="text-xl font-extrabold">
                {editingPatient ? 'Edit Patient / Customer' : 'Add Patient / Customer'}
              </h2>
              <button
                type="button"
                disabled={saving}
                onClick={() => setFormOpen(false)}
                className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/15 hover:bg-white/25 disabled:opacity-60"
                aria-label="Close"
              >
                <X className="h-6 w-6" />
              </button>
            </div>
            <form onSubmit={handleSavePatient} className="space-y-4 p-5">
              {error && (
                <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
                  {error}
                </div>
              )}
              <div>
                <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                  Patient / Customer Name *
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Kwame Mensah"
                  className="h-13 w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                  required
                />
              </div>
              <div>
                <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                  Phone Number
                </label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="e.g. 0244556677"
                  className="h-13 w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setFormOpen(false)}
                  className="min-h-13 rounded-2xl border border-slate-300 bg-white font-bold text-slate-700 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex min-h-13 items-center justify-center gap-2 rounded-2xl bg-teal-700 font-extrabold text-white hover:bg-teal-800 disabled:opacity-60 dark:bg-teal-600 dark:hover:bg-teal-500"
                >
                  {saving && <Loader2 className="h-5 w-5 animate-spin" />}
                  {editingPatient ? 'Save Changes' : 'Add Patient'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Record Credit Payment Modal */}
      {payingPatient && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl dark:border dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between bg-teal-700 px-5 py-4 text-white dark:bg-teal-800">
              <h2 className="text-xl font-extrabold">Record Credit Payment</h2>
              <button
                type="button"
                onClick={() => setPayingPatient(null)}
                className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/15 hover:bg-white/25"
                aria-label="Close"
              >
                <X className="h-6 w-6" />
              </button>
            </div>
            <form onSubmit={handleRecordPayment} className="space-y-4 p-5">
              <div className="rounded-2xl bg-orange-50 p-4 text-center dark:bg-orange-950/50">
                <p className="text-sm font-bold text-slate-700 dark:text-slate-300">
                  {payingPatient.name} owes
                </p>
                <p className="mt-1 text-3xl font-extrabold text-red-600 dark:text-red-400">
                  {formatGHS(payingPatient.amount_owed)}
                </p>
              </div>

              {payError && (
                <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
                  {payError}
                </div>
              )}

              <div>
                <label className="mb-1 block text-sm font-bold text-slate-700 dark:text-slate-300">
                  Amount Paid Today (GH¢)
                </label>
                <input
                  type="number"
                  min="0.01"
                  max={payingPatient.amount_owed}
                  step="0.01"
                  value={payAmount}
                  onChange={(e) => {
                    setPayAmount(e.target.value);
                    setPayIdemKey(createMovementIdempotencyKey('repay'));
                    if (payError) setPayError('');
                  }}
                  className="h-14 w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 text-xl font-extrabold text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
                  required
                />
                <button
                  type="button"
                  onClick={() => {
                    setPayAmount(payingPatient.amount_owed.toFixed(2));
                    setPayIdemKey(createMovementIdempotencyKey('repay'));
                    if (payError) setPayError('');
                  }}
                  className="mt-2 rounded-xl bg-teal-50 px-3 py-1.5 text-xs font-bold text-teal-800 hover:bg-teal-100 dark:bg-teal-950/70 dark:text-teal-300 dark:hover:bg-teal-900/70"
                >
                  Pay Full Amount ({formatGHS(payingPatient.amount_owed)})
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setPayingPatient(null)}
                  className="min-h-13 rounded-2xl border border-slate-300 bg-white font-bold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex min-h-13 items-center justify-center gap-2 rounded-2xl bg-teal-700 font-extrabold text-white hover:bg-teal-800 disabled:opacity-60 dark:bg-teal-600 dark:hover:bg-teal-500"
                >
                  {saving && <Loader2 className="h-5 w-5 animate-spin" />}
                  Save Payment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
