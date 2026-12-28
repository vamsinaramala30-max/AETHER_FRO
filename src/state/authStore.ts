import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { clearUserSession, registerAuthStateResetter } from '../auth/clearUserSession';
import { useNotificationStore } from './notificationStore';

export interface User {
  id: string;
  email: string;
  name: string;
  avatarUrl?: string;
  role: 'admin' | 'member' | 'viewer';
}

interface AuthState {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;

  setAuth: (user: User, token: string, refreshToken?: string) => void;
  setUser: (user: User) => void;
  setLoading: (isLoading: boolean) => void;
  setError: (error: string | null) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      token: null,
      isAuthenticated: false,
      isLoading: false,
      error: null,

      setAuth: (user, token, refreshToken?: string) => {
        set({ user, token, isAuthenticated: true, error: null, isLoading: false });
        try {
          localStorage.setItem('aether_access_token', token);
          localStorage.setItem('aether-auth-token', token);
          localStorage.setItem('auth_token', token);
          if (refreshToken) {
            localStorage.setItem('aether_refresh_token', refreshToken);
          }
          void useNotificationStore.getState().fetchNotifications();
        } catch {
          // Ignore storage error
        }
      },

      setUser: (user) => set({ user }),

      setLoading: (isLoading) => set({ isLoading }),

      setError: (error) => set({ error, isLoading: false }),

      logout: () => {
        clearUserSession();
      },
    }),
    {
      name: 'aether-auth-storage',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        user: state.user,
        token: state.token,
        isAuthenticated: Boolean(state.token && state.isAuthenticated),
      }),
    },
  ),
);

registerAuthStateResetter(() => {
  useAuthStore.setState({
    user: null,
    token: null,
    isAuthenticated: false,
    error: null,
    isLoading: false,
  });
});
