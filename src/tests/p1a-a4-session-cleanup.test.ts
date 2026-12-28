import { describe, it, expect, vi, beforeEach } from 'vitest';
import { apiClient } from '@/api/client';
import { authApi } from '@/api/auth.api';
import { authService } from '@/auth/authservice';
import { clearUserSession, USER_CACHE_STORAGE_KEYS } from '@/auth/clearUserSession';
import { getSessionEpoch } from '@/auth/sessionEpoch';
import { queryClient } from '@/lib/queryClient';
import { socketClient } from '@/lib/socketClient';
import { useAIStore } from '@/ai/ai-store';
import { useAIStore as useLegacyAIStore } from '@/state/aiStore';
import { useAuthStore } from '@/state/authStore';
import { useAutomationStore } from '@/state/automationStore';
import { useKnowledgeStore } from '@/state/knowledgeStore';
import { useNotificationStore } from '@/state/notificationStore';
import { useProjectStore } from '@/state/projectStore';
import { useSettingsStore } from '@/state/settingsStore';
import { useWorkspaceStore } from '@/state/workspaceStore';
import { useCalendarStore } from '@/workspace/calendar/store/calendarStore';
import { useEventStore } from '@/workspace/calendar/store/eventStore';
import { useFilterStore } from '@/workspace/calendar/store/filterStore';
import { useNotificationStore as useCalendarNotificationStore } from '@/workspace/calendar/store/notificationStore';

function seedUserAData() {
  localStorage.setItem('aether_access_token', 'token-user-a');
  localStorage.setItem('aether_refresh_token', 'refresh-user-a');
  localStorage.setItem('aether_auth_user', JSON.stringify({ id: 'user-a', email: 'a@example.com' }));
  localStorage.setItem('aether-auth-token', 'token-user-a');
  localStorage.setItem('auth_token', 'token-user-a');
  localStorage.setItem('aether_token', 'token-user-a');
  localStorage.setItem('aether-auth-storage', JSON.stringify({ state: { token: 'token-user-a' } }));

  for (const key of USER_CACHE_STORAGE_KEYS) {
    localStorage.setItem(key, `user-a-${key}`);
  }
  localStorage.setItem('aether_ai_cache_prompt_1', 'cached-user-a-ai');

  // Global UI preferences that must survive logout
  localStorage.setItem('aether-theme', 'light');
  localStorage.setItem('aether_theme_preference', 'ocean');
  localStorage.setItem('aether_file_view_mode', 'grid');

  queryClient.setQueryData(['projects', 'user-a'], [{ id: 'proj-a' }]);

  useAuthStore.setState({
    user: { id: 'user-a', email: 'a@example.com', name: 'User A', role: 'member' },
    token: 'token-user-a',
    isAuthenticated: true,
  });
  useAIStore.setState({ activeConversationId: 'conv-a' } as any);
  useLegacyAIStore.setState({
    conversations: [{ id: 'conv-a', title: 'Secret A', createdAt: '', updatedAt: '', model: 'm' }],
    activeConversationId: 'conv-a',
    messages: { 'conv-a': [] },
  });
  useNotificationStore.setState({
    notifications: [
      {
        id: 'n-a',
        type: 'system',
        title: 'User A alert',
        description: 'Private',
        time: 'now',
        read: false,
        createdAt: new Date().toISOString(),
      },
    ],
    unreadCount: 1,
  });
  useProjectStore.setState({
    projects: [{ id: 'p-a', name: 'Proj A', description: '', status: 'active', updatedAt: '' }],
    activeProject: { id: 'p-a', name: 'Proj A', description: '', status: 'active', updatedAt: '' },
  });
  useAutomationStore.setState({
    workflows: [{ id: 'w-a', name: 'WF A', status: 'active' }],
  });
  useKnowledgeStore.setState({
    documents: [{ id: 'd-a', title: 'Doc A', type: 'pdf', size: 1, uploadedAt: '' }],
    searchQuery: 'secret',
  });
  useWorkspaceStore.setState({
    workspaces: [{ id: 'ws-a', name: 'WS A', slug: 'ws-a', membersCount: 1 }],
    currentWorkspace: { id: 'ws-a', name: 'WS A', slug: 'ws-a', membersCount: 1 },
  });
  useSettingsStore.setState({
    settings: {
      theme: 'light',
      emailNotifications: false,
      defaultAIModel: 'custom-a',
      language: 'fr',
      timezone: 'Asia/Tokyo',
    },
  });
  useCalendarStore.setState({
    calendars: [{ id: 'cal-a', name: 'Cal A' } as any],
    selectedCalendarIds: ['cal-a'],
  });
  useEventStore.setState({
    events: [{ id: 'ev-a', title: 'Event A' } as any],
    selectedEvent: { id: 'ev-a', title: 'Event A' } as any,
  });
  useFilterStore.getState().setFilter('query', 'user-a-filter');
  useCalendarNotificationStore.setState({
    notifications: [{ id: 'cn-a' } as any],
  });

  (socketClient as any).currentWorkspaceId = 'ws-a';
}

describe('P1-A Stage A4: Complete user-session cleanup & cross-account isolation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    queryClient.clear();
    (socketClient as any).currentWorkspaceId = null;
  });

  it('clears QueryClient, Socket.IO, auth keys, user caches, and all user-scoped stores while preserving global prefs', () => {
    const deleteSpy = vi.spyOn(apiClient, 'delete').mockResolvedValue({} as any);
    const disconnectSpy = vi.spyOn(socketClient, 'disconnect');
    const cancelSpy = vi.spyOn(queryClient, 'cancelQueries');
    const clearSpy = vi.spyOn(queryClient, 'clear');

    seedUserAData();
    const epochBefore = getSessionEpoch();

    clearUserSession();

    expect(getSessionEpoch()).toBe(epochBefore + 1);
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect((socketClient as any).currentWorkspaceId).toBeNull();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryCache().getAll()).toEqual([]);

    // Never deletes server notifications during cleanup (Stage A3 preserved)
    expect(deleteSpy).not.toHaveBeenCalled();

    // Auth keys removed
    expect(localStorage.getItem('aether_access_token')).toBeNull();
    expect(localStorage.getItem('aether_refresh_token')).toBeNull();
    expect(localStorage.getItem('aether_auth_user')).toBeNull();
    expect(localStorage.getItem('aether-auth-token')).toBeNull();
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem('aether_token')).toBeNull();
    expect(localStorage.getItem('aether-auth-storage')).toBeNull();

    // User caches removed (including dynamic prefix keys)
    for (const key of USER_CACHE_STORAGE_KEYS) {
      expect(localStorage.getItem(key)).toBeNull();
    }
    expect(localStorage.getItem('aether_ai_cache_prompt_1')).toBeNull();

    // Global preferences preserved
    expect(localStorage.getItem('aether-theme')).toBe('light');
    expect(localStorage.getItem('aether_theme_preference')).toBe('ocean');
    expect(localStorage.getItem('aether_file_view_mode')).toBe('grid');

    // All user-scoped stores reset
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().token).toBeNull();
    expect(useAIStore.getState().activeConversationId).toBeNull();
    expect(useLegacyAIStore.getState().conversations).toEqual([]);
    expect(useLegacyAIStore.getState().messages).toEqual({});
    expect(useNotificationStore.getState().notifications).toEqual([]);
    expect(useNotificationStore.getState().unreadCount).toBe(0);
    expect(useProjectStore.getState().projects).toEqual([]);
    expect(useProjectStore.getState().activeProject).toBeNull();
    expect(useAutomationStore.getState().workflows).toEqual([]);
    expect(useKnowledgeStore.getState().documents).toEqual([]);
    expect(useKnowledgeStore.getState().searchQuery).toBe('');
    expect(useWorkspaceStore.getState().workspaces).toEqual([]);
    expect(useWorkspaceStore.getState().currentWorkspace).toBeNull();
    expect(useSettingsStore.getState().settings.defaultAIModel).toBe('aether-core-v1');
    expect(useCalendarStore.getState().calendars).toEqual([]);
    expect(useEventStore.getState().events).toEqual([]);
    expect(useFilterStore.getState().filters.query).toBe('');
    expect(useCalendarNotificationStore.getState().notifications).toEqual([]);
  });

  it('authService.signOut calls server logout BEFORE purging tokens and runs full cleanup even on network failure', async () => {
    seedUserAData();
    const callOrder: string[] = [];
    vi.spyOn(authApi, 'logout').mockImplementation(async () => {
      callOrder.push(`server-logout:${localStorage.getItem('aether_access_token')}`);
      throw new Error('network down');
    });
    const deleteSpy = vi.spyOn(apiClient, 'delete').mockResolvedValue({} as any);
    const disconnectSpy = vi.spyOn(socketClient, 'disconnect');

    await authService.signOut();

    expect(callOrder).toEqual(['server-logout:token-user-a']);
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('aether_access_token')).toBeNull();
    expect(useProjectStore.getState().projects).toEqual([]);
    expect(useWorkspaceStore.getState().currentWorkspace).toBeNull();
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('authService.clearLocalSession (used by AdminDashboard logout) performs full cleanup and notifies SIGNED_OUT', () => {
    seedUserAData();
    const events: string[] = [];
    const sub = authService.subscribeToAuthChanges((event) => {
      events.push(event);
    });

    authService.clearLocalSession();
    sub.unsubscribe();

    expect(events).toContain('SIGNED_OUT');
    expect(localStorage.getItem('aether_access_token')).toBeNull();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useWorkspaceStore.getState().currentWorkspace).toBeNull();
    expect(queryClient.getQueryCache().getAll()).toEqual([]);
  });

  it('ignores stale in-flight notification fetch after session teardown (User A -> User B isolation)', async () => {
    let resolveUserA!: (v: any) => void;
    vi.spyOn(apiClient, 'get').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveUserA = resolve;
        }),
    );

    const inflight = useNotificationStore.getState().fetchNotifications();
    clearUserSession();

    resolveUserA({
      data: {
        items: [
          { id: 'stale-a', title: 'User A Secret', message: 'Should not appear', isRead: false },
        ],
      },
    });
    await inflight;

    expect(useNotificationStore.getState().notifications).toEqual([]);
    expect(localStorage.getItem('aether_notifications')).toBeNull();
  });

  it('does not allow a slow prior signOut to wipe a newer User B signIn session', async () => {
    seedUserAData();
    let resolveLogoutA!: () => void;
    vi.spyOn(authApi, 'logout').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveLogoutA = resolve;
        }),
    );
    vi.spyOn(authApi, 'login').mockResolvedValue({
      user: { id: 'user-b', email: 'b@example.com', fullName: 'User B', role: 'USER' },
      tokens: { accessToken: 'token-user-b', refreshToken: 'refresh-user-b' },
    } as any);

    const logoutPromise = authService.signOut();
    await authService.signIn('b@example.com', 'password123');
    resolveLogoutA();
    await logoutPromise;

    expect(localStorage.getItem('aether_access_token')).toBe('token-user-b');
  });

  it('explicit clearAll still sends DELETE /notifications/clear-all (Stage A3 regression)', () => {
    const deleteSpy = vi.spyOn(apiClient, 'delete').mockResolvedValue({} as any);
    useNotificationStore.getState().clearAll();
    expect(deleteSpy).toHaveBeenCalledWith('/notifications/clear-all');
  });
});
