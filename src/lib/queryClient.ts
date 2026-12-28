import { QueryClient } from '@tanstack/react-query';

/**
 * Shared TanStack Query client so session cleanup can cancel and clear
 * cached server state on logout or session expiry.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 minutes
      gcTime: 1000 * 60 * 30, // 30 minutes
      retry: 2,
      refetchOnWindowFocus: false,
    },
  },
});
