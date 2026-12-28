import { purgeAllStoredAuth } from '../api/client';
import { queryClient } from '../lib/queryClient';
import { socketClient } from '../lib/socketClient';
import { useAIStore } from '../ai/ai-store';
import { useAIStore as useLegacyAIStore } from '../state/aiStore';
import { useNotificationStore } from '../state/notificationStore';
import { useProjectStore } from '../state/projectStore';
import { useAutomationStore } from '../state/automationStore';
import { useKnowledgeStore } from '../state/knowledgeStore';
import { useWorkspaceStore } from '../state/workspaceStore';
import { useSettingsStore } from '../state/settingsStore';
import { useCalendarStore } from '../workspace/calendar/store/calendarStore';
import { useEventStore } from '../workspace/calendar/store/eventStore';
import { useFilterStore } from '../workspace/calendar/store/filterStore';
import { useNotificationStore as useCalendarNotificationStore } from '../workspace/calendar/store/notificationStore';
import { advanceSessionEpoch } from './sessionEpoch';

/**
 * User-specific persisted localStorage keys to remove on session teardown.
 * Deliberately excludes global UI preferences such as theme and view mode
 * (`aether-theme`, `aether_theme_preference`, `aether_file_view_mode`, etc.).
 */
export const USER_CACHE_STORAGE_KEYS: readonly string[] = [
  'aether_notifications',
  'aether_notes_workspace_v2',
  'aether_notes',
  'aether_docs',
  'aether_workspace_recent_files',
  'aether-planner-v2',
  'focus-timer-history',
  'aether_focus_history_v2',
  'aether_active_focus_session',
  'aether_pending_focus_sessions',
  'aether_ai_active_conv',
  'aether_assistant_conversations',
  'aether_assistant_active_id',
  'aether_assistant_drafts',
  'aether_last_visit',
  'aether_last_message_index',
];

const USER_CACHE_KEY_PREFIXES: readonly string[] = ['aether_ai_cache_'];

const authStateResetters = new Set<() => void>();

/**
 * Allows `useAuthStore` to register its local state reset without creating a
 * circular import between `clearUserSession` and `authStore`.
 */
export function registerAuthStateResetter(reset: () => void): () => void {
  authStateResetters.add(reset);
  return () => {
    authStateResetters.delete(reset);
  };
}

function clearUserLocalStorage(): void {
  if (typeof localStorage === 'undefined') return;

  for (const key of USER_CACHE_STORAGE_KEYS) {
    try {
      localStorage.removeItem(key);
    } catch {
      // Ignore storage errors
    }
  }

  try {
    const keysToDelete: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && USER_CACHE_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        keysToDelete.push(key);
      }
    }
    for (const key of keysToDelete) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage enumeration errors
  }
}

function resetUserStores(): void {
  // Non-destructive local-only notification reset (preserves Stage A3: never calls DELETE).
  try {
    useNotificationStore.getState().resetLocal();
  } catch {
    // Ignore store reset errors
  }

  try {
    useAIStore.getState().resetStore();
  } catch {
    // Ignore
  }

  try {
    useLegacyAIStore.setState({
      conversations: [],
      activeConversationId: null,
      messages: {},
      assistantStatus: 'idle',
      isTyping: false,
      error: null,
    });
  } catch {
    // Ignore
  }

  try {
    useProjectStore.setState({
      projects: [],
      activeProject: null,
      isLoading: false,
      error: null,
    });
  } catch {
    // Ignore
  }

  try {
    useAutomationStore.setState({
      workflows: [],
      isLoading: false,
      error: null,
    });
  } catch {
    // Ignore
  }

  try {
    useKnowledgeStore.setState({
      documents: [],
      searchQuery: '',
      isLoading: false,
      error: null,
    });
  } catch {
    // Ignore
  }

  try {
    useWorkspaceStore.setState({
      workspaces: [],
      currentWorkspace: null,
      isLoading: false,
      error: null,
    });
  } catch {
    // Ignore
  }

  try {
    useSettingsStore.setState({
      settings: {
        theme: 'dark',
        emailNotifications: true,
        defaultAIModel: 'aether-core-v1',
        language: 'en',
        timezone: 'UTC',
      },
      isLoading: false,
      error: null,
    });
  } catch {
    // Ignore
  }

  try {
    useCalendarStore.setState({
      calendars: [],
      selectedCalendarIds: [],
      isLoading: false,
      error: null,
    });
  } catch {
    // Ignore
  }

  try {
    useEventStore.setState({
      events: [],
      selectedEvent: null,
      isEventFormOpen: false,
      isEventDetailsOpen: false,
      editingEvent: null,
      historyStack: [],
    });
  } catch {
    // Ignore
  }

  try {
    useFilterStore.getState().resetFilters();
  } catch {
    // Ignore
  }

  try {
    useCalendarNotificationStore.setState({ notifications: [] });
  } catch {
    // Ignore
  }

  for (const resetAuth of authStateResetters) {
    try {
      resetAuth();
    } catch {
      // Ignore
    }
  }
}

/**
 * Single authoritative client-side teardown for logout, expired session, and
 * admin logout. Never calls server-destructive endpoints such as
 * DELETE /notifications/clear-all.
 */
export function clearUserSession(): void {
  // 1. Invalidate any in-flight async auth/data responses started before teardown.
  advanceSessionEpoch();

  // 2. Disconnect realtime socket and drop active workspace binding.
  try {
    socketClient.disconnect();
  } catch {
    // Ignore disconnect errors
  }

  // 3. Cancel and clear all cached server state in TanStack Query.
  try {
    void queryClient.cancelQueries();
    queryClient.clear();
  } catch {
    // Ignore QueryClient cleanup errors
  }

  // 4. Reset all active user-scoped Zustand stores (including registered authStore).
  //    Run before purging persisted keys so Zustand `persist` middleware cannot
  //    re-write cleared keys like `aether-auth-storage`.
  resetUserStores();

  // 5. Purge auth keys and user-specific persisted caches (preserving global prefs).
  purgeAllStoredAuth();
  clearUserLocalStorage();
}
