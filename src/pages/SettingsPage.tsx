import { useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Loader2,
  Save,
  LogOut,
  Database,
  AlertCircle,
} from 'lucide-react';
import { ThemeToggle } from '../components/ThemeToggle';
import { useNotifications } from '../context/NotificationContext';
import { savePharmacyProfile } from '../lib/store';
import { isSupabaseConfigured } from '../lib/supabase';
import type { PharmacyProfile } from '../types';

interface SettingsPageProps {
  profile: PharmacyProfile;
  onSaved: (updated: PharmacyProfile) => void;
  onSignOut: () => void;
}

export function SettingsPage({
  profile,
  onSaved,
  onSignOut,
}: SettingsPageProps) {
  const notify = useNotifications();
  const [pharmacyName, setPharmacyName] = useState(profile.pharmacy_name);
  const [pharmacistName, setPharmacistName] = useState(profile.pharmacist_name);
  const [licenseNumber, setLicenseNumber] = useState(profile.license_number);
  const [phone, setPhone] = useState(profile.phone);
  const [location, setLocation] = useState(profile.location);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState('');
  const [error, setError] = useState('');

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSavedMsg('');
    setError('');
    if (!pharmacyName.trim()) {
      setError('Pharmacy Name is required.');
      return;
    }

    setSaving(true);
    try {
      const updated = await savePharmacyProfile({
        ...profile,
        pharmacy_name: pharmacyName,
        pharmacist_name: pharmacistName,
        license_number: licenseNumber,
        phone,
        location,
        currency: 'GH¢',
      });
      onSaved(updated);
      setSavedMsg('Settings saved! Receipts will now use these details.');
      notify.success(
        'Settings updated successfully!',
        'Receipts will now use your updated pharmacy details.'
      );
    } catch (err) {
      const classified = notify.notifyError('Update settings', err);
      setError(classified.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
          Settings
        </h1>
        <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
          These details appear on every printed and WhatsApp receipt
        </p>
      </div>

      {/* Appearance Toggle */}
      <div className="flex flex-col gap-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-base font-extrabold text-slate-900 dark:text-slate-100">
            Appearance
          </p>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Choose Light or Dark theme
          </p>
        </div>
        <div className="w-full sm:w-52">
          <ThemeToggle variant="segmented" />
        </div>
      </div>

      <form
        onSubmit={handleSave}
        className="space-y-4 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-6"
      >
        {error && (
          <div className="flex items-start gap-2 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {savedMsg && (
          <div className="flex items-start gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
            <span>{savedMsg}</span>
          </div>
        )}

        <div>
          <label className="mb-1.5 block text-sm font-bold text-slate-700 dark:text-slate-300">
            Pharmacy / Chemical Shop Name *
          </label>
          <input
            type="text"
            value={pharmacyName}
            onChange={(e) => setPharmacyName(e.target.value)}
            placeholder="e.g. Osu Grace Pharmacy"
            className="h-13 w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
            required
          />
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-bold text-slate-700 dark:text-slate-300">
            Pharmacist Name
          </label>
          <input
            type="text"
            value={pharmacistName}
            onChange={(e) => setPharmacistName(e.target.value)}
            placeholder="e.g. Pharm. Yaw Mensah"
            className="h-13 w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-bold text-slate-700 dark:text-slate-300">
            License Number
          </label>
          <input
            type="text"
            value={licenseNumber}
            onChange={(e) => setLicenseNumber(e.target.value)}
            placeholder="e.g. PC/GH/2024/0841"
            className="h-13 w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-bold text-slate-700 dark:text-slate-300">
            Phone Number
          </label>
          <input
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="e.g. 0244123456"
            className="h-13 w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-bold text-slate-700 dark:text-slate-300">
            Location
          </label>
          <input
            type="text"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="e.g. Oxford Street, Osu, Accra"
            className="h-13 w-full rounded-2xl border border-slate-300 bg-slate-50 px-4 text-base text-slate-900 outline-none focus:border-teal-600 focus:bg-white focus:ring-2 focus:ring-teal-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-teal-500 dark:focus:bg-slate-800 dark:focus:ring-teal-900"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-sm font-bold text-slate-700 dark:text-slate-300">
            Currency
          </label>
          <div className="flex h-13 w-full items-center justify-between rounded-2xl border border-teal-200 bg-teal-50 px-4 text-base font-extrabold text-teal-900 dark:border-teal-800/70 dark:bg-teal-950/60 dark:text-teal-200">
            <span>Ghana Cedis (GH¢)</span>
            <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-bold text-teal-700 dark:bg-slate-900 dark:text-teal-300">
              GH¢
            </span>
          </div>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="mt-2 flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-teal-700 px-6 text-lg font-extrabold text-white shadow-lg shadow-teal-700/20 transition hover:bg-teal-800 active:scale-[0.99] disabled:opacity-60 dark:bg-teal-600 dark:hover:bg-teal-500"
        >
          {saving ? (
            <Loader2 className="h-5 w-5 animate-spin" />
          ) : (
            <Save className="h-5 w-5" />
          )}
          Save Settings
        </button>
      </form>

      {/* Database connection status */}
      <div className="flex items-start gap-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div
          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
            isSupabaseConfigured
              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300'
              : 'bg-amber-50 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300'
          }`}
        >
          <Database className="h-5 w-5" />
        </div>
        <div>
          <p className="text-sm font-extrabold text-slate-900 dark:text-slate-100">
            {isSupabaseConfigured
              ? 'Supabase Cloud Connected'
              : 'Running in Local Preview Mode'}
          </p>
          <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
            {isSupabaseConfigured
              ? 'Your medicines, sales, patients, and suppliers are securely synced with Supabase.'
              : 'Data is saved only in this browser. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to your .env file and run supabase/schema.sql to sync with Supabase.'}
          </p>
        </div>
      </div>

      {/* Log Out */}
      <button
        type="button"
        onClick={onSignOut}
        className="flex min-h-13 w-full items-center justify-center gap-2 rounded-2xl border-2 border-red-200 bg-red-50 px-4 text-base font-extrabold text-red-700 transition hover:bg-red-100 dark:border-red-800/70 dark:bg-red-950/40 dark:text-red-300 dark:hover:bg-red-950/70"
      >
        <LogOut className="h-5 w-5" />
        Log Out
      </button>
    </div>
  );
}
