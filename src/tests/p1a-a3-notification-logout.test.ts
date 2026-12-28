import { describe, it, expect, vi, beforeEach } from 'vitest';
import { apiClient } from '@/api/client';
import { useAuthStore, type User } from '@/state/authStore';
import { useNotificationStore } from '@/state/notificationStore';

const userA: User = {
  id: 'user-a',
  email: 'a@example.com',
  name: 'User A',
  role: 'member',
};

const userB: User = {
  id: 'user-b',
  email: 'b@example.com',
  name: 'User B',
  role: 'member',
};

describe('P1-A Stage A3: Non-destructive notification logout', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    useAuthStore.setState({
      user: null,
      token: null,
      isAuthenticated: false,
      isLoading: false,
      error: null,
    });
    useNotificationStore.setState({
      notifications: [
        {
          id: 'srv-1',
          type: 'system',
          title: 'Server Notification',
          description: 'Must survive logout',
          time: 'Just now',
          read: false,
          createdAt: '2026-12-26T10:00:00.000Z',
        },
      ],
      unreadCount: 1,
    });
    localStorage.setItem(
      'aether_notifications',
      JSON.stringify(useNotificationStore.getState().notifications),
    );
  });

  it('resetLocal clears only local state and storage without calling DELETE', () => {
    const deleteSpy = vi.spyOn(apiClient, 'delete').mockResolvedValue({} as any);

    useNotificationStore.getState().resetLocal();

    expect(deleteSpy).not.toHaveBeenCalled();
    expect(useNotificationStore.getState().notifications).toEqual([]);
    expect(useNotificationStore.getState().unreadCount).toBe(0);
    expect(localStorage.getItem('aether_notifications')).toBeNull();
  });

  it('useAuthStore.logout calls resetLocal and never sends DELETE /notifications/clear-all', () => {
    const deleteSpy = vi.spyOn(apiClient, 'delete').mockResolvedValue({} as any);
    const getSpy = vi.spyOn(apiClient, 'get').mockResolvedValue({ data: { items: [] } } as any);

    useAuthStore.getState().setAuth(userA, 'tok-a', 'ref-a');
    expect(getSpy).toHaveBeenCalledWith('/notifications');

    useAuthStore.getState().logout();

    expect(deleteSpy).not.toHaveBeenCalled();
    expect(useNotificationStore.getState().notifications).toEqual([]);
    expect(useNotificationStore.getState().unreadCount).toBe(0);
    expect(localStorage.getItem('aether_notifications')).toBeNull();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it('preserves explicit clearAll behavior sending DELETE /notifications/clear-all', () => {
    const deleteSpy = vi.spyOn(apiClient, 'delete').mockResolvedValue({} as any);

    useNotificationStore.getState().clearAll();

    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(deleteSpy).toHaveBeenCalledWith('/notifications/clear-all');
    expect(useNotificationStore.getState().notifications).toEqual([]);
    expect(useNotificationStore.getState().unreadCount).toBe(0);
  });

  it('reloads preserved server notifications on relogin after logout', async () => {
    const deleteSpy = vi.spyOn(apiClient, 'delete').mockResolvedValue({} as any);
    vi.spyOn(apiClient, 'get').mockResolvedValue({
      data: {
        items: [
          {
            id: 'srv-1',
            type: 'SECURITY',
            title: 'Preserved alert',
            message: 'Still on server',
            isRead: false,
            createdAt: '2026-12-26T10:00:00.000Z',
          },
        ],
      },
    } as any);

    useAuthStore.getState().logout();
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(useNotificationStore.getState().notifications).toEqual([]);

    useAuthStore.getState().setAuth(userA, 'tok-a-2', 'ref-a-2');
    await Promise.resolve();
    await Promise.resolve();

    expect(useNotificationStore.getState().notifications).toHaveLength(1);
    expect(useNotificationStore.getState().notifications[0].id).toBe('srv-1');
    expect(useNotificationStore.getState().unreadCount).toBe(1);
    expect(localStorage.getItem('aether_notifications')).toContain('srv-1');
  });

  it('does not leak User A notifications to User B when server returns empty list', async () => {
    vi.spyOn(apiClient, 'delete').mockResolvedValue({} as any);
    vi.spyOn(apiClient, 'get').mockResolvedValue({ data: { items: [] } } as any);

    useAuthStore.getState().logout();
    useAuthStore.getState().setAuth(userB, 'tok-b', 'ref-b');
    await Promise.resolve();
    await Promise.resolve();

    expect(useNotificationStore.getState().notifications).toEqual([]);
    expect(useNotificationStore.getState().unreadCount).toBe(0);
  });
});
