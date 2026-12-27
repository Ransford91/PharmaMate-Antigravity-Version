import { Loader2 } from 'lucide-react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export function FullScreenAuthLoader({ message = 'Checking your session...' }: { message?: string }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#f4f8f9] text-teal-800 dark:bg-[#0b1220] dark:text-teal-300">
      <Loader2 className="h-10 w-10 animate-spin" />
      <p className="mt-3 text-base font-bold">{message}</p>
    </div>
  );
}

/**
 * Guards authenticated pharmacy routes.
 * Redirects unauthenticated visitors to /login and preserves their target path.
 */
export function ProtectedRoute() {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return <FullScreenAuthLoader message="Loading PharmaMate POS..." />;
  }

  if (!user) {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  return <Outlet />;
}

/**
 * Prevents signed-in users from landing back on /login or /signup.
 */
export function PublicOnlyRoute() {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return <FullScreenAuthLoader message="Loading PharmaMate POS..." />;
  }

  if (user) {
    const state = location.state as { from?: { pathname?: string; search?: string } } | null;
    const fromPath = state?.from?.pathname;
    const safeTarget =
      fromPath &&
      fromPath.startsWith('/') &&
      !fromPath.startsWith('/login') &&
      !fromPath.startsWith('/signup')
        ? `${fromPath}${state?.from?.search ?? ''}`
        : '/pos';

    return <Navigate to={safeTarget} replace />;
  }

  return <Outlet />;
}
