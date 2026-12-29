import { useEffect, useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle2,
  Cross,
  Eye,
  EyeOff,
  Info,
  Loader2,
  Lock,
  Mail,
  MessageCircle,
  Phone,
  ShieldCheck,
  Smartphone,
  User,
} from 'lucide-react';
import { ThemeToggle } from '../components/ThemeToggle';
import { useAuth } from '../context/AuthContext';
import { useNotifications } from '../context/NotificationContext';
import { DEMO_EMAIL, DEMO_PASSWORD } from '../lib/localSeed';

interface AuthPageProps {
  initialMode: 'login' | 'signup';
}

const HIGHLIGHTS = [
  {
    icon: ShieldCheck,
    title: 'Expiry & Low-Stock Alerts',
    desc: 'Blocks expired sales automatically and warns before stock runs out.',
  },
  {
    icon: Smartphone,
    title: 'Cash, MoMo & Credit Ready',
    desc: 'Accept Cash, MTN MoMo, Telecel Cash, Card, or customer credit.',
  },
  {
    icon: MessageCircle,
    title: 'Print & WhatsApp Receipts',
    desc: 'Share dosage, batch number, and expiry details in one tap.',
  },
];

export function AuthPage({ initialMode }: AuthPageProps) {
  const { signIn, signUp, isSupabaseConfigured } = useAuth();
  const notify = useNotifications();
  const navigate = useNavigate();
  const location = useLocation();

  const [mode, setMode] = useState<'login' | 'signup'>(initialMode);
  const [email, setEmail] = useState(isSupabaseConfigured ? '' : DEMO_EMAIL);
  const [password, setPassword] = useState(isSupabaseConfigured ? '' : DEMO_PASSWORD);
  const [pharmacyName, setPharmacyName] = useState('');
  const [pharmacistName, setPharmacistName] = useState('');
  const [phone, setPhone] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  useEffect(() => {
    setMode(initialMode);
    setError('');
    setSuccessMsg('');
  }, [initialMode]);

  const getRedirectTarget = () => {
    const state = location.state as { from?: { pathname?: string; search?: string } } | null;
    const fromPath = state?.from?.pathname;
    if (
      fromPath &&
      fromPath.startsWith('/') &&
      !fromPath.startsWith('/login') &&
      !fromPath.startsWith('/signup')
    ) {
      return `${fromPath}${state?.from?.search ?? ''}`;
    }
    return '/pos';
  };

  const switchMode = (next: 'login' | 'signup') => {
    setMode(next);
    setError('');
    setSuccessMsg('');
    if (next === 'signup' && !isSupabaseConfigured && email === DEMO_EMAIL) {
      setEmail('');
      setPassword('');
    }
    navigate(next === 'login' ? '/login' : '/signup', {
      replace: true,
      state: location.state,
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError('');
    setSuccessMsg('');

    if (!email.trim() || !password) {
      setError('Please enter your email and password.');
      return;
    }

    if (mode === 'signup') {
      if (!pharmacyName.trim()) {
        setError('Please enter your Pharmacy Name.');
        return;
      }
      if (!pharmacistName.trim()) {
        setError('Please enter the Pharmacist Name.');
        return;
      }
      if (!phone.trim()) {
        setError('Please enter your Phone Number.');
        return;
      }
      if (password.length < 6) {
        setError('Password must be at least 6 characters.');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        await signIn(email, password);
        notify.success('Signed in successfully!', 'Welcome back to PharmaMate POS.');
        navigate(getRedirectTarget(), { replace: true });
      } else {
        const res = await signUp({
          email,
          password,
          pharmacyName,
          pharmacistName,
          phone,
        });
        if (res.needsEmailConfirmation) {
          const msg = 'Account created! Please check your email to confirm, then log in.';
          setSuccessMsg(msg);
          notify.info('Check your email to confirm', msg);
          setMode('login');
          navigate('/login', { replace: true, state: location.state });
        } else if (res.user) {
          notify.success('Account created successfully!', 'Welcome to PharmaMate POS.');
          navigate(getRedirectTarget(), { replace: true });
        }
      }
    } catch (err) {
      const classified = notify.notifyError(
        mode === 'login' ? 'Sign in' : 'Sign up',
        err
      );
      setError(classified.message);
    } finally {
      setSubmitting(false);
    }
  };

  const inputClassName =
    'h-12 w-full rounded-2xl border border-slate-200 bg-slate-50/80 pl-11 pr-4 text-[15px] font-medium text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-teal-600 focus:bg-white focus:ring-4 focus:ring-teal-500/15 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-teal-400 dark:focus:bg-slate-800 dark:focus:ring-teal-400/15 sm:h-13';

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center overflow-x-hidden bg-[#f4f8f9] px-4 py-6 dark:bg-[#0b1220] sm:px-6 sm:py-10">
      {/* Subtle Ambient Background */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -left-24 -top-24 h-80 w-80 rounded-full bg-teal-300/20 blur-3xl dark:bg-teal-600/10" />
        <div className="absolute -bottom-28 -right-20 h-96 w-96 rounded-full bg-sky-300/20 blur-3xl dark:bg-sky-600/10" />
      </div>

      {/* Main Split Card */}
      <div className="relative z-10 grid w-full max-w-[440px] overflow-hidden rounded-[2rem] border border-slate-200/80 bg-white shadow-2xl shadow-slate-900/10 dark:border-slate-800 dark:bg-slate-900 dark:shadow-black/40 lg:max-w-5xl lg:grid-cols-12">
        {/* Left Brand & Trust Panel (Desktop) */}
        <section className="relative hidden flex-col justify-between overflow-hidden bg-gradient-to-br from-teal-800 via-teal-700 to-sky-800 p-10 text-white lg:col-span-6 lg:flex">
          {/* Decorative soft glow */}
          <div className="pointer-events-none absolute -right-16 -top-16 h-64 w-64 rounded-full bg-white/10 blur-3xl" />
          <div className="pointer-events-none absolute -bottom-20 -left-16 h-64 w-64 rounded-full bg-sky-300/20 blur-3xl" />
          <div
            className="pointer-events-none absolute inset-0 opacity-[0.07]"
            style={{
              backgroundImage:
                'radial-gradient(circle at 1px 1px, #ffffff 1px, transparent 0)',
              backgroundSize: '24px 24px',
            }}
          />

          {/* Top Brand */}
          <div className="relative flex items-center gap-3.5">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-teal-700 shadow-lg shadow-teal-950/20">
              <Cross className="h-7 w-7 fill-teal-700" />
            </div>
            <div>
              <p className="text-xl font-extrabold leading-tight tracking-tight">
                PharmaMate POS
              </p>
              <p className="text-xs font-semibold text-teal-100">
                Ghana Pharmacy &amp; Chemical Shop
              </p>
            </div>
          </div>

          {/* Middle Copy + Highlights */}
          <div className="relative my-10 space-y-8">
            <div>
              <span className="inline-flex items-center rounded-full bg-white/15 px-3 py-1 text-xs font-bold tracking-wide text-teal-50 ring-1 ring-white/25 backdrop-blur-xs">
                Built for Ghana (GH¢)
              </span>
              <h2 className="mt-4 text-3xl font-extrabold leading-[1.15] tracking-tight xl:text-[2.15rem]">
                Run your pharmacy counter with confidence.
              </h2>
              <p className="mt-3 max-w-md text-sm font-medium leading-relaxed text-teal-100/95">
                Simple enough for everyday use, powerful enough to track your sales,
                stock, credit customers, and expiry dates in one place.
              </p>
            </div>

            <div className="space-y-4">
              {HIGHLIGHTS.map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.title}
                    className="flex items-start gap-3.5 rounded-2xl bg-white/10 p-3.5 ring-1 ring-white/15 backdrop-blur-xs"
                  >
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 text-teal-100">
                      <Icon className="h-5 w-5" />
                    </div>
                    <div>
                      <p className="text-sm font-extrabold text-white">
                        {item.title}
                      </p>
                      <p className="mt-0.5 text-xs font-medium leading-relaxed text-teal-100/90">
                        {item.desc}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Footer Meta */}
          <div className="relative flex items-center justify-between border-t border-white/15 pt-5 text-xs font-semibold text-teal-100/90">
            <span>Works on phone &amp; laptop</span>
            <span>Simple • Fast • Secure</span>
          </div>
        </section>

        {/* Right Form Panel */}
        <section className="flex flex-col justify-center p-6 sm:p-8 lg:col-span-6 lg:p-10">
          {/* Top Row: Compact mobile brand + Theme toggle */}
          <div className="mb-6 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 lg:hidden">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-700 to-sky-700 text-white shadow-md shadow-teal-700/20">
                <Cross className="h-5 w-5 fill-white" />
              </div>
              <div>
                <p className="text-base font-extrabold leading-tight tracking-tight text-slate-900 dark:text-slate-100">
                  PharmaMate POS
                </p>
                <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  Pharmacy &amp; Chemical Shop
                </p>
              </div>
            </div>

            <div className="hidden lg:block" />
            <ThemeToggle variant="compact" />
          </div>

          {/* Welcome Heading */}
          <div className="mb-6">
            <h1 className="text-2xl font-extrabold tracking-tight text-slate-950 dark:text-slate-100 sm:text-3xl">
              {mode === 'login' ? 'Welcome back' : 'Create your account'}
            </h1>
            <p className="mt-1.5 text-sm font-medium text-slate-500 dark:text-slate-400">
              {mode === 'login'
                ? 'Log in to access your pharmacy counter and sales.'
                : 'Set up your pharmacy or chemical shop in under a minute.'}
            </p>
          </div>

          {/* Login / Sign Up Segmented Switcher */}
          <div
            role="tablist"
            aria-label="Account mode"
            className="mb-6 grid grid-cols-2 gap-1 rounded-2xl bg-slate-100 p-1.5 ring-1 ring-slate-200/70 dark:bg-slate-800 dark:ring-slate-700/80"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              onClick={() => switchMode('login')}
              className={`min-h-11 rounded-xl text-sm font-extrabold transition ${
                mode === 'login'
                  ? 'bg-white text-teal-800 shadow-sm ring-1 ring-slate-200/70 dark:bg-slate-900 dark:text-teal-300 dark:ring-slate-700'
                  : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              Log In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signup'}
              onClick={() => switchMode('signup')}
              className={`min-h-11 rounded-xl text-sm font-extrabold transition ${
                mode === 'signup'
                  ? 'bg-white text-teal-800 shadow-sm ring-1 ring-slate-200/70 dark:bg-slate-900 dark:text-teal-300 dark:ring-slate-700'
                  : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              Sign Up
            </button>
          </div>

          {error && (
            <div className="mb-4 flex items-start gap-2.5 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="mb-4 flex items-start gap-2.5 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'signup' && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                <div className="sm:col-span-2 lg:col-span-1 xl:col-span-2">
                  <label
                    htmlFor="pharmacy-name"
                    className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400"
                  >
                    Pharmacy / Chemical Shop Name
                  </label>
                  <div className="relative">
                    <Building2 className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
                    <input
                      id="pharmacy-name"
                      type="text"
                      value={pharmacyName}
                      onChange={(e) => setPharmacyName(e.target.value)}
                      placeholder="e.g. Osu Grace Pharmacy"
                      className={inputClassName}
                      required
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="pharmacist-name"
                    className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400"
                  >
                    Pharmacist Name
                  </label>
                  <div className="relative">
                    <User className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
                    <input
                      id="pharmacist-name"
                      type="text"
                      value={pharmacistName}
                      onChange={(e) => setPharmacistName(e.target.value)}
                      placeholder="e.g. Yaw Mensah"
                      className={inputClassName}
                      required
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="phone"
                    className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400"
                  >
                    Phone Number
                  </label>
                  <div className="relative">
                    <Phone className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
                    <input
                      id="phone"
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="e.g. 0244123456"
                      className={inputClassName}
                      required
                    />
                  </div>
                </div>
              </div>
            )}

            <div>
              <label
                htmlFor="email"
                className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400"
              >
                Email Address
              </label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
                <input
                  id="email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className={inputClassName}
                  required
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="password"
                className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400"
              >
                Password
              </label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
                <input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'login' ? 'Enter your password' : 'Create a password'}
                  className={`${inputClassName} pr-12`}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute inset-y-0 right-1 flex w-10 items-center justify-center rounded-xl text-slate-400 transition hover:text-slate-700 dark:text-slate-500 dark:hover:text-slate-200"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                </button>
              </div>
              {mode === 'signup' && (
                <p className="mt-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                  Must be at least 6 characters.
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="mt-2 flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-teal-700 to-teal-600 px-6 py-3.5 text-base font-extrabold text-white shadow-lg shadow-teal-700/25 transition hover:from-teal-800 hover:to-teal-700 active:scale-[0.99] disabled:opacity-60 dark:from-teal-600 dark:to-teal-500 dark:hover:from-teal-500 dark:hover:to-teal-400"
            >
              {submitting ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : null}
              <span>{mode === 'login' ? 'Log In' : 'Create Pharmacy Account'}</span>
              {!submitting && <ArrowRight className="h-5 w-5" />}
            </button>
          </form>

          {/* Bottom helper switch */}
          <p className="mt-6 text-center text-sm font-medium text-slate-500 dark:text-slate-400">
            {mode === 'login' ? "Don't have an account yet? " : 'Already have an account? '}
            <button
              type="button"
              onClick={() => switchMode(mode === 'login' ? 'signup' : 'login')}
              className="font-extrabold text-teal-700 transition hover:text-teal-800 hover:underline dark:text-teal-300 dark:hover:text-teal-200"
            >
              {mode === 'login' ? 'Sign up free' : 'Log in'}
            </button>
          </p>

          {!isSupabaseConfigured && (
            <div className="mt-5 flex items-start gap-2.5 rounded-2xl border border-sky-200 bg-sky-50 p-3.5 text-xs text-sky-900 dark:border-sky-800/60 dark:bg-sky-950/50 dark:text-sky-200">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
              <div>
                <p className="font-bold">Local preview mode</p>
                <p className="mt-0.5 text-sky-800 dark:text-sky-300">
                  Supabase is not connected yet, so demo data is saved in this browser.
                  Demo login is pre-filled (<span className="font-semibold">{DEMO_EMAIL}</span>).
                  Add <span className="font-mono font-semibold">VITE_SUPABASE_URL</span> and{' '}
                  <span className="font-mono font-semibold">VITE_SUPABASE_ANON_KEY</span> in{' '}
                  <span className="font-mono font-semibold">.env</span> to connect Supabase.
                </p>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
