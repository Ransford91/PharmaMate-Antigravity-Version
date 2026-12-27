import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';

interface ThemeToggleProps {
  variant?: 'segmented' | 'compact' | 'header';
  className?: string;
}

export function ThemeToggle({
  variant = 'segmented',
  className = '',
}: ThemeToggleProps) {
  const { isDark, setTheme, toggleTheme } = useTheme();

  if (variant === 'header') {
    return (
      <button
        type="button"
        onClick={toggleTheme}
        aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
        title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
        className={`flex h-10 w-10 items-center justify-center rounded-xl bg-white/15 text-white ring-1 ring-white/25 backdrop-blur-xs transition hover:bg-white/25 active:scale-95 ${className}`}
      >
        {isDark ? (
          <Sun className="h-5 w-5 text-amber-300" />
        ) : (
          <Moon className="h-5 w-5 text-white" />
        )}
      </button>
    );
  }

  if (variant === 'compact') {
    return (
      <button
        type="button"
        onClick={toggleTheme}
        aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
        className={`group inline-flex h-10 items-center gap-2 rounded-full border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 shadow-sm transition hover:border-teal-300 hover:bg-slate-50 active:scale-95 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:border-teal-500/60 dark:hover:bg-slate-700 ${className}`}
      >
        <span className="relative flex h-5 w-5 items-center justify-center">
          {isDark ? (
            <Sun className="h-4 w-4 text-amber-400 transition-transform group-hover:rotate-12" />
          ) : (
            <Moon className="h-4 w-4 text-teal-700 transition-transform group-hover:-rotate-12" />
          )}
        </span>
        <span>{isDark ? 'Light' : 'Dark'}</span>
      </button>
    );
  }

  return (
    <div
      role="group"
      aria-label="Color theme"
      className={`grid grid-cols-2 gap-1 rounded-2xl bg-slate-100 p-1 ring-1 ring-slate-200/80 dark:bg-slate-800/90 dark:ring-slate-700 ${className}`}
    >
      <button
        type="button"
        onClick={() => setTheme('light')}
        aria-pressed={!isDark}
        className={`flex min-h-10 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold transition ${
          !isDark
            ? 'bg-white text-teal-800 shadow-sm ring-1 ring-slate-200/70'
            : 'text-slate-400 hover:text-slate-200'
        }`}
      >
        <Sun className={`h-4 w-4 ${!isDark ? 'text-amber-500' : ''}`} />
        Light
      </button>
      <button
        type="button"
        onClick={() => setTheme('dark')}
        aria-pressed={isDark}
        className={`flex min-h-10 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold transition ${
          isDark
            ? 'bg-slate-900 text-teal-300 shadow-sm ring-1 ring-slate-700'
            : 'text-slate-500 hover:text-slate-800'
        }`}
      >
        <Moon className={`h-4 w-4 ${isDark ? 'text-teal-300' : ''}`} />
        Dark
      </button>
    </div>
  );
}
