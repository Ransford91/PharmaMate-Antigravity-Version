import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  getCurrentSession,
  signInWithEmail,
  signOutAccount,
  signUpAccount,
  type SignUpPayload,
} from '../lib/store';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import type { AuthUser } from '../types';

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  isSupabaseConfigured: boolean;
  signIn: (email: string, password: string) => Promise<AuthUser>;
  signUp: (payload: SignUpPayload) => Promise<{
    user: AuthUser | null;
    needsEmailConfirmation: boolean;
  }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncTick, setSyncTick] = useState(0);

  // Verify the user's identity via Supabase getClaims() (JWT verification + auto-refresh)
  // outside the onAuthStateChange callback to avoid auth lock deadlocks.
  useEffect(() => {
    let active = true;

    async function verifyAuth() {
      try {
        const verifiedUser = await getCurrentSession();
        if (!active) return;
        setUser(verifiedUser);
      } catch {
        if (!active) return;
        setUser(null);
      } finally {
        if (active) setLoading(false);
      }
    }

    void verifyAuth();

    return () => {
      active = false;
    };
  }, [syncTick]);

  // Subscribe to Supabase Auth events synchronously (no awaited API calls inside callback).
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return;

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || !session) {
        if (event === 'SIGNED_OUT') {
          setUser(null);
          setLoading(false);
        }
        return;
      }

      if (
        event === 'SIGNED_IN' ||
        event === 'TOKEN_REFRESHED' ||
        event === 'USER_UPDATED'
      ) {
        // Trigger a verified getClaims() check outside this callback.
        setSyncTick((tick) => tick + 1);
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    const signedInUser = await signInWithEmail(email, password);
    setUser(signedInUser);
    setLoading(false);
    return signedInUser;
  }, []);

  const signUp = useCallback(async (payload: SignUpPayload) => {
    const result = await signUpAccount(payload);
    if (result.user) {
      setUser(result.user);
      setLoading(false);
    }
    return result;
  }, []);

  const signOut = useCallback(async () => {
    await signOutAccount();
    setUser(null);
    setLoading(false);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      isSupabaseConfigured,
      signIn,
      signUp,
      signOut,
    }),
    [user, loading, signIn, signUp, signOut]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside an AuthProvider.');
  }
  return ctx;
}
