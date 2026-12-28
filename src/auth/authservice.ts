import { authApi, AuthApiResult, UserDTO } from '../api/auth.api';
import { authConfig } from '../config/auth.config';
import { normalizeUserProfile } from './userProfile';
import { ApiError, getOrStartRefresh, resetAuthExpiredFlag } from '../api/client';
import { env } from '../config/environment';
import { registerAuthInitPromise } from './authCoordinator';
import { clearUserSession } from './clearUserSession';
import { advanceSessionEpoch, getSessionEpoch } from './sessionEpoch';

export interface AuthUser extends UserDTO {
  firstName?: string;
  lastName?: string;
  [key: string]: unknown;
}

export interface AuthSession {
  accessToken: string;
  refreshToken?: string;
  user: AuthUser;
}

export interface AuthResponse {
  user: AuthUser | null;
  error: Error | null;
}

type AuthChangeEvent = 'SIGNED_IN' | 'SIGNED_OUT' | 'TOKEN_REFRESHED' | 'TOKEN_EXPIRED';
type AuthChangeListener = (event: AuthChangeEvent, session: AuthSession | null) => void;

const listeners = new Set<AuthChangeListener>();
let currentSession: AuthSession | null = null;
let initializationPromise: Promise<{ session: AuthSession | null; error: Error | null }> | null =
  null;

const USER_CACHE_KEY = 'aether_auth_user';

const isDebugAuth = import.meta.env.DEV && import.meta.env.VITE_DEBUG_AUTH === 'true';
function debugAuth(level: 'info' | 'warn' | 'error', message: string, ...args: unknown[]) {
  if (isDebugAuth) {
    if (level === 'error') console.error(`[AUTH_DIAG] ${message}`, ...args);
    else if (level === 'warn') console.warn(`[AUTH_DIAG] ${message}`, ...args);
    else console.info(`[AUTH_DIAG] ${message}`, ...args);
  }
}

function notifyListeners(event: AuthChangeEvent, session: AuthSession | null) {
  const sameSession =
    currentSession !== null &&
    session !== null &&
    currentSession.accessToken === session.accessToken &&
    currentSession.refreshToken === session.refreshToken &&
    currentSession.user?.id === session.user?.id &&
    currentSession.user?.email === session.user?.email;

  if (sameSession && event !== 'TOKEN_REFRESHED') {
    return;
  }

  currentSession = session;

  listeners.forEach((listener) => {
    try {
      listener(event, session);
    } catch (err) {
      console.error('[AuthService] Error in listener callback:', err);
    }
  });
}

export function _resetSessionState(): void {
  currentSession = null;
  initializationPromise = null;
  registerAuthInitPromise(null);
  clearUserSession();
}

function getStoredToken(key: string): string | null {
  try {
    const value = localStorage.getItem(key);
    return value && value.trim() !== '' ? value : null;
  } catch {
    return null;
  }
}

function getStoredAccessToken(): string | null {
  return getStoredToken(authConfig.tokenKey);
}

function getStoredRefreshToken(): string | null {
  return getStoredToken(authConfig.refreshTokenKey);
}

function getStoredUser(): AuthUser | null {
  try {
    const raw = localStorage.getItem(USER_CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

function setStoredTokens(
  tokens: { accessToken: string; refreshToken?: string },
  user?: AuthUser,
): void {
  try {
    resetAuthExpiredFlag();
    localStorage.setItem(authConfig.tokenKey, tokens.accessToken);
    // Keep backward-compatible keys in sync
    localStorage.setItem('aether-auth-token', tokens.accessToken);
    localStorage.setItem('auth_token', tokens.accessToken);
    if (tokens.refreshToken) {
      localStorage.setItem(authConfig.refreshTokenKey, tokens.refreshToken);
    }
    if (user) {
      localStorage.setItem(USER_CACHE_KEY, JSON.stringify(user));
    }
    // Keep Zustand store state in sync if present
    try {
      const zustandStore = localStorage.getItem('aether-auth-storage');
      if (zustandStore) {
        const parsed = JSON.parse(zustandStore);
        if (parsed?.state) {
          parsed.state.token = tokens.accessToken;
          parsed.state.isAuthenticated = true;
          if (user) parsed.state.user = user;
          localStorage.setItem('aether-auth-storage', JSON.stringify(parsed));
        }
      }
    } catch {
      /* ignore */
    }
  } catch (err) {
    console.error('[AuthService] Error storing tokens:', err);
  }
}

function clearStoredTokens(): void {
  clearUserSession();
}

function isTokenExpired(token: string): boolean {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (typeof payload.exp !== 'number') {
      return false;
    }
    // Buffer by 30 seconds
    return Date.now() >= payload.exp * 1000 - 30000;
  } catch {
    return true;
  }
}

function createSession(user: AuthUser, accessToken: string, refreshToken?: string): AuthSession {
  return {
    accessToken,
    refreshToken,
    user,
  };
}

function normalizeAuthUser(input: unknown): AuthUser {
  const normalized = normalizeUserProfile(input as Record<string, unknown> | null | undefined);

  return {
    ...normalized,
    id: normalized.id,
    email: normalized.email,
    name: normalized.name,
    fullName: normalized.fullName,
    firstName: normalized.firstName,
    lastName: normalized.lastName,
    role:
      typeof (input as Record<string, unknown> | null | undefined)?.role === 'string'
        ? ((input as Record<string, unknown>).role as string)
        : 'USER',
    avatarUrl: typeof normalized.avatarUrl === 'string' ? normalized.avatarUrl : null,
    bio: typeof normalized.bio === 'string' ? normalized.bio : null,
    company: typeof normalized.company === 'string' ? normalized.company : null,
    timezone: typeof normalized.timezone === 'string' ? normalized.timezone : 'UTC',
    language: typeof normalized.language === 'string' ? normalized.language : 'en',
    isEmailVerified:
      typeof normalized.isEmailVerified === 'boolean' ? normalized.isEmailVerified : false,
  } as AuthUser;
}

async function buildUserFromResponse(response: AuthApiResult | UserDTO): Promise<AuthUser> {
  if ('user' in response && response.user) {
    return normalizeAuthUser(response.user);
  }

  if ('id' in response && typeof response.id === 'string') {
    return normalizeAuthUser(response);
  }

  throw new Error('Unable to normalize authenticated user');
}

async function refreshSessionUsingRefreshToken(
  refreshToken: string,
): Promise<{ session: AuthSession | null; error: Error | null }> {
  const startEpoch = getSessionEpoch();
  debugAuth('warn', 'TOKEN_REFRESH_STARTED (authservice)');
  try {
    const refreshResult = await getOrStartRefresh();
    if (getSessionEpoch() !== startEpoch) {
      return { session: null, error: null };
    }
    if (!refreshResult.accessToken || refreshResult.isAuthError) {
      throw new Error('Refresh operation did not return a valid access token');
    }

    const user = await buildUserFromResponse(await authApi.getCurrentUser());
    if (getSessionEpoch() !== startEpoch) {
      return { session: null, error: null };
    }
    const activeRefreshToken = getStoredRefreshToken() || refreshToken;
    setStoredTokens(
      { accessToken: refreshResult.accessToken, refreshToken: activeRefreshToken },
      user,
    );

    const session = createSession(user, refreshResult.accessToken, activeRefreshToken);
    currentSession = session;
    notifyListeners('TOKEN_REFRESHED', session);
    debugAuth('warn', 'TOKEN_REFRESH_SUCCESS (authservice)');
    return { session, error: null };
  } catch (error: unknown) {
    if (getSessionEpoch() !== startEpoch) {
      return { session: null, error: null };
    }
    const isAuthError =
      error instanceof ApiError &&
      (error.status === 400 || error.status === 401 || error.status === 403 || error.status === 422);

    const cachedUser = getStoredUser();
    const currentAccessToken = getStoredAccessToken();

    // If it's a temporary network/server error and the existing access token is still valid, retain session
    if (!isAuthError && currentAccessToken && !isTokenExpired(currentAccessToken) && cachedUser) {
      debugAuth(
        'warn',
        'Temporary refresh failure; active access token remains valid.',
      );
      const session = createSession(cachedUser, currentAccessToken, refreshToken);
      currentSession = session;
      return { session, error: null };
    }

    debugAuth(
      'error',
      'TOKEN_REFRESH_FAILED - Session expired or invalid. Clearing tokens (authservice)',
    );
    clearStoredTokens();
    currentSession = null;
    notifyListeners('TOKEN_EXPIRED', null);
    return {
      session: null,
      error: error instanceof Error ? error : new Error('Token refresh failed'),
    };
  }
}

async function resolveSession(): Promise<{ session: AuthSession | null; error: Error | null }> {
  const startEpoch = getSessionEpoch();
  debugAuth('info', 'AUTH_INIT - Resolving session...');
  const accessToken = getStoredAccessToken();
  const refreshToken = getStoredRefreshToken();
  const cachedUser = getStoredUser();

  if (accessToken && !isTokenExpired(accessToken)) {
    try {
      const user = await buildUserFromResponse(await authApi.getCurrentUser());
      if (getSessionEpoch() !== startEpoch) {
        return { session: null, error: null };
      }
      setStoredTokens({ accessToken, refreshToken: refreshToken || undefined }, user);
      const session = createSession(user, accessToken, refreshToken ?? undefined);
      currentSession = session;
      debugAuth('info', 'AUTH_RESTORED - Session active with valid access token');
      return { session, error: null };
    } catch (error: unknown) {
      if (getSessionEpoch() !== startEpoch) {
        return { session: null, error: null };
      }
      const isAuthError =
        error instanceof ApiError &&
        (error.status === 401 ||
          error.status === 403 ||
          error.code === 'REVOKED_TOKEN' ||
          error.code === 'UNAUTHORIZED' ||
          error.code === 'USER_NOT_FOUND');

      if (isAuthError) {
        debugAuth(
          'warn',
          'Access token rejected by server (REVOKED_TOKEN/401). Attempting session refresh...',
        );
        if (refreshToken) {
          return await refreshSessionUsingRefreshToken(refreshToken);
        }
        debugAuth('warn', 'SESSION_INVALID - Token revoked and no refresh token available');
        clearStoredTokens();
        currentSession = null;
        notifyListeners('TOKEN_EXPIRED', null);
        return {
          session: null,
          error: error instanceof Error ? error : new Error('Session invalidated'),
        };
      }

      if (cachedUser) {
        debugAuth(
          'warn',
          'NETWORK_ERROR/API_5XX on getCurrentUser - Restoring session from cached profile',
        );
        const session = createSession(cachedUser, accessToken, refreshToken ?? undefined);
        currentSession = session;
        return { session, error: null };
      }
      if (refreshToken) {
        return await refreshSessionUsingRefreshToken(refreshToken);
      }
      clearStoredTokens();
      currentSession = null;
      return {
        session: null,
        error: error instanceof Error ? error : new Error('Session validation failed'),
      };
    }
  }

  if (refreshToken) {
    return await refreshSessionUsingRefreshToken(refreshToken);
  }

  // Clean anonymous visitor state - absence of session is expected for new visitors, not a failure
  if (!accessToken && !refreshToken) {
    debugAuth('info', 'AUTH_ANONYMOUS - No stored session credentials (visitor is anonymous).');
    clearStoredTokens();
    currentSession = null;
    return { session: null, error: null };
  }

  debugAuth('warn', 'SESSION_INVALID - Credentials expired, revoked, or invalid. Clearing tokens.');
  clearStoredTokens();
  currentSession = null;
  return { session: null, error: null };
}

export const authService = {
  async initialize(): Promise<{ session: AuthSession | null; error: Error | null }> {
    if (currentSession && !isTokenExpired(currentSession.accessToken)) {
      return { session: currentSession, error: null };
    }

    if (!initializationPromise) {
      initializationPromise = resolveSession().finally(() => {
        initializationPromise = null;
        registerAuthInitPromise(null);
      });
      registerAuthInitPromise(initializationPromise);
    }

    return initializationPromise;
  },

  async signUp(
    firstName: string,
    lastName: string,
    email: string,
    password: string,
  ): Promise<AuthResponse> {
    const startEpoch = getSessionEpoch();
    try {
      const result = await authApi.register({ firstName, lastName, email, password });
      if (getSessionEpoch() !== startEpoch) {
        return { user: null, error: null };
      }
      if (!result.tokens?.accessToken) {
        throw new Error('Registration response did not provide authentication tokens');
      }

      const user = await buildUserFromResponse(result.user ?? (await authApi.getCurrentUser()));
      if (getSessionEpoch() !== startEpoch) {
        return { user: null, error: null };
      }
      advanceSessionEpoch();
      setStoredTokens(result.tokens, user);
      const session = createSession(user, result.tokens.accessToken, result.tokens.refreshToken);
      notifyListeners('SIGNED_IN', session);
      return { user, error: null };
    } catch (error: unknown) {
      return {
        user: null,
        error: error instanceof Error ? error : new Error('Registration failed'),
      };
    }
  },

  async signIn(email: string, password: string): Promise<AuthResponse> {
    const startEpoch = getSessionEpoch();
    try {
      const result = await authApi.login({ email, password });
      if (getSessionEpoch() !== startEpoch) {
        return { user: null, error: null };
      }
      if (!result.tokens?.accessToken) {
        throw new Error('Login did not return a valid access token');
      }

      const user = await buildUserFromResponse(result.user ?? (await authApi.getCurrentUser()));
      if (getSessionEpoch() !== startEpoch) {
        return { user: null, error: null };
      }
      advanceSessionEpoch();
      setStoredTokens(result.tokens, user);
      const session = createSession(user, result.tokens.accessToken, result.tokens.refreshToken);
      notifyListeners('SIGNED_IN', session);
      return { user, error: null };
    } catch (error: unknown) {
      return {
        user: null,
        error: error instanceof Error ? error : new Error('Login failed'),
      };
    }
  },

  signInWithGoogle(): void {
    const isProd = import.meta.env.PROD || import.meta.env.MODE === 'production';
    const fallbackBase = isProd
      ? (typeof window !== 'undefined' ? window.location.origin : '')
      : 'http://localhost:5001';
    const rawBaseUrl =
      env.VITE_API_BASE_URL?.replace(/\/api(\/v\d)?\/?$/, '') ||
      fallbackBase;
    window.location.href = `${rawBaseUrl}/api/auth/google`;
  },

  async handleGoogleCallbackToken(token: string, refreshToken?: string): Promise<AuthResponse> {
    const startEpoch = getSessionEpoch();
    try {
      setStoredTokens({ accessToken: token, refreshToken: refreshToken || undefined });
      const user = await buildUserFromResponse(await authApi.getCurrentUser());
      if (getSessionEpoch() !== startEpoch) {
        return { user: null, error: null };
      }
      advanceSessionEpoch();
      setStoredTokens({ accessToken: token, refreshToken: refreshToken || undefined }, user);
      const session = createSession(user, token, refreshToken || undefined);
      notifyListeners('SIGNED_IN', session);
      return { user, error: null };
    } catch (error: unknown) {
      if (getSessionEpoch() === startEpoch) {
        clearStoredTokens();
      }
      return {
        user: null,
        error:
          error instanceof Error
            ? error
            : new Error('OAuth authentication token resolution failed'),
      };
    }
  },

  clearLocalSession(): void {
    clearUserSession();
    currentSession = null;
    initializationPromise = null;
    registerAuthInitPromise(null);
    notifyListeners('SIGNED_OUT', null);
  },

  async signOut(): Promise<{ error: Error | null }> {
    const startEpoch = getSessionEpoch();
    try {
      const accessToken = getStoredAccessToken();
      if (accessToken) {
        await authApi.logout().catch((err) => {
          console.warn('[AuthService] Server logout endpoint warning:', err);
        });
      }
      return { error: null };
    } catch (error: unknown) {
      return {
        error: error instanceof Error ? error : new Error('Logout failed'),
      };
    } finally {
      if (getSessionEpoch() === startEpoch) {
        this.clearLocalSession();
      }
    }
  },

  async getCurrentSession(): Promise<{ session: AuthSession | null; error: Error | null }> {
    if (currentSession && !isTokenExpired(currentSession.accessToken)) {
      return { session: currentSession, error: null };
    }
    return this.initialize();
  },

  subscribeToAuthChanges(callback: AuthChangeListener) {
    listeners.add(callback);

    const handleStorageChange = (e: StorageEvent) => {
      if (
        e.key === authConfig.tokenKey ||
        e.key === authConfig.refreshTokenKey ||
        e.key === USER_CACHE_KEY
      ) {
        if (!e.newValue && e.key === authConfig.tokenKey) {
          currentSession = null;
          notifyListeners('SIGNED_OUT', null);
          return;
        }

        resolveSession().then(({ session }) => {
          if (session) {
            notifyListeners('SIGNED_IN', session);
          } else {
            notifyListeners('SIGNED_OUT', null);
          }
        });
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('storage', handleStorageChange);
    }

    return {
      unsubscribe: () => {
        listeners.delete(callback);
        if (typeof window !== 'undefined') {
          window.removeEventListener('storage', handleStorageChange);
        }
      },
    };
  },
};
