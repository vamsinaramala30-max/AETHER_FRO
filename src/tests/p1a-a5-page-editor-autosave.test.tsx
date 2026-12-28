import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { PageEditor } from '@/knowledge/notes/components/PageEditor';
import { notesService } from '@/knowledge/notes/notesService';
import { advanceSessionEpoch } from '@/auth/sessionEpoch';
import type { Page } from '@/knowledge/notes/notes.types';

function makePage(id: string, title: string, formattedContent = '<p>Initial</p>'): Page {
  return {
    id,
    title,
    content: 'Initial',
    formattedContent,
    tags: [],
    category: 'General',
    isPinned: false,
    isFavorite: false,
    isArchived: false,
    isQuickNote: false,
    notebookId: 'nb-1',
    sectionId: 'sec-1',
    order: 0,
    createdAt: '2026-12-26T10:00:00.000Z',
    updatedAt: '2026-12-26T10:00:00.000Z',
    userId: 'user-1',
  };
}

describe('P1-A Stage A5: PageEditor autosave, switching, ordering & sanitization', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('debounces rapid typing and sends only the latest sanitized snapshot', async () => {
    const pageA = makePage('page-a', 'Page A');
    const saveSpy = vi.spyOn(notesService, 'savePage').mockImplementation(async (id, updates) => ({
      page: { ...pageA, id, ...updates },
      offline: false,
    }));
    const onSaved = vi.fn();

    render(<PageEditor page={pageA} onSaved={onSaved} onDeleted={vi.fn()} />);
    const editor = screen.getByRole('textbox', { name: 'Page content' });

    editor.innerHTML = '<p>Draft 1</p>';
    fireEvent.input(editor);
    await act(async () => {
      vi.advanceTimersByTime(400);
    });

    editor.innerHTML = '<p>Draft 2</p><script>alert(1)</script><img src=x onerror=alert(2)>';
    fireEvent.input(editor);
    await act(async () => {
      vi.advanceTimersByTime(900);
    });

    expect(saveSpy).toHaveBeenCalledTimes(1);
    const [savedId, payload] = saveSpy.mock.calls[0];
    expect(savedId).toBe('page-a');
    expect(payload.formattedContent).toContain('<p>Draft 2</p>');
    expect(payload.formattedContent).not.toMatch(/<script/i);
    expect(payload.formattedContent).not.toMatch(/onerror/i);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('flushes captured Page A snapshot before switching to Page B (no cross-page overwrite)', async () => {
    const pageA = makePage('page-a', 'Page A', '<p>Original A</p>');
    const pageB = makePage('page-b', 'Page B', '<p>Original B</p>');
    const saveSpy = vi.spyOn(notesService, 'savePage').mockImplementation(async (id, updates) => ({
      page: { ...(id === 'page-a' ? pageA : pageB), id, ...updates },
      offline: false,
    }));
    const onSaved = vi.fn();

    const { rerender } = render(<PageEditor page={pageA} onSaved={onSaved} onDeleted={vi.fn()} />);
    const editor = screen.getByRole('textbox', { name: 'Page content' });
    editor.innerHTML = '<p>Edited A</p>';
    fireEvent.input(editor);

    // Switch to Page B before the 900ms debounce fires.
    await act(async () => {
      rerender(<PageEditor page={pageB} onSaved={onSaved} onDeleted={vi.fn()} />);
    });

    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(saveSpy.mock.calls[0][0]).toBe('page-a');
    expect(saveSpy.mock.calls[0][1].formattedContent).toBe('<p>Edited A</p>');
    expect(editor.innerHTML).toBe('<p>Original B</p>');

    // Advancing past debounce must NOT trigger a second save of Page B into Page A.
    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    expect(saveSpy).toHaveBeenCalledTimes(1);
  });

  it('flushes pending edit on unmount targeting the original page ID', async () => {
    const pageA = makePage('page-a', 'Page A');
    const saveSpy = vi.spyOn(notesService, 'savePage').mockResolvedValue({
      page: pageA,
      offline: false,
    });
    const onSaved = vi.fn();

    const { unmount } = render(<PageEditor page={pageA} onSaved={onSaved} onDeleted={vi.fn()} />);
    const titleInput = screen.getByRole('textbox', { name: 'Page title' });
    fireEvent.change(titleInput, { target: { value: 'Updated Title Before Unmount' } });

    await act(async () => {
      unmount();
    });

    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(saveSpy.mock.calls[0][0]).toBe('page-a');
    expect(saveSpy.mock.calls[0][1].title).toBe('Updated Title Before Unmount');
  });

  it('ignores out-of-order older in-flight save responses', async () => {
    const pageA = makePage('page-a', 'Page A');
    const resolvers: Array<(value: { page: Page; offline: boolean }) => void> = [];

    vi.spyOn(notesService, 'savePage').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const onSaved = vi.fn();

    render(<PageEditor page={pageA} onSaved={onSaved} onDeleted={vi.fn()} />);
    const titleInput = screen.getByRole('textbox', { name: 'Page title' });

    // Trigger Save #1
    fireEvent.change(titleInput, { target: { value: 'Version 1' } });
    await act(async () => {
      vi.advanceTimersByTime(900);
    });

    // Trigger Save #2 while Save #1 is still in flight
    fireEvent.change(titleInput, { target: { value: 'Version 2' } });
    await act(async () => {
      vi.advanceTimersByTime(900);
    });

    expect(resolvers).toHaveLength(2);

    // Resolve Save #2 FIRST (newer)
    await act(async () => {
      resolvers[1]({ page: { ...pageA, title: 'Version 2' }, offline: false });
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Version 2' }));

    // Resolve Save #1 LATE (older) — must be ignored!
    await act(async () => {
      resolvers[0]({ page: { ...pageA, title: 'Version 1' }, offline: false });
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('preserves pending snapshot and shows Retry when save rejects', async () => {
    const pageA = makePage('page-a', 'Page A');
    const saveSpy = vi
      .spyOn(notesService, 'savePage')
      .mockRejectedValueOnce(new Error('500 Server Error'))
      .mockResolvedValueOnce({
        page: { ...pageA, title: 'Recovered Edit' },
        offline: false,
      });
    const onSaved = vi.fn();

    render(<PageEditor page={pageA} onSaved={onSaved} onDeleted={vi.fn()} />);
    const titleInput = screen.getByRole('textbox', { name: 'Page title' });
    fireEvent.change(titleInput, { target: { value: 'Recovered Edit' } });

    await act(async () => {
      vi.advanceTimersByTime(900);
      await Promise.resolve();
      await Promise.resolve();
    });

    const retryBtn = screen.getByRole('button', { name: /Save failed.*Retry/i });
    expect(onSaved).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(retryBtn);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(saveSpy).toHaveBeenCalledTimes(2);
    expect(saveSpy.mock.calls[1][1].title).toBe('Recovered Edit');
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Saved just now/i)).toBeTruthy();
  });

  it('preserves legitimate rich formatting while stripping dangerous HTML on save', async () => {
    const pageA = makePage('page-a', 'Page A');
    const saveSpy = vi.spyOn(notesService, 'savePage').mockResolvedValue({
      page: pageA,
      offline: false,
    });

    render(<PageEditor page={pageA} onSaved={vi.fn()} onDeleted={vi.fn()} />);
    const editor = screen.getByRole('textbox', { name: 'Page content' });
    editor.innerHTML =
      '<h1>Heading</h1><p><strong>Bold</strong> <a href="https://example.com" target="_blank">Link</a></p><iframe src="https://evil.example"></iframe>';
    fireEvent.input(editor);

    await act(async () => {
      vi.advanceTimersByTime(900);
    });

    const savedHtml = saveSpy.mock.calls[0][1].formattedContent || '';
    expect(savedHtml).toContain('<h1>Heading</h1>');
    expect(savedHtml).toContain('<strong>Bold</strong>');
    expect(savedHtml).toContain('href="https://example.com"');
    expect(savedHtml).toContain('rel="noopener noreferrer"');
    expect(savedHtml).not.toMatch(/<iframe/i);
  });

  it('does not flush stale pending edit after session epoch advances (logout)', async () => {
    const pageA = makePage('page-a', 'Page A');
    const saveSpy = vi.spyOn(notesService, 'savePage').mockResolvedValue({
      page: pageA,
      offline: false,
    });

    const { unmount } = render(<PageEditor page={pageA} onSaved={vi.fn()} onDeleted={vi.fn()} />);
    const titleInput = screen.getByRole('textbox', { name: 'Page title' });
    fireEvent.change(titleInput, { target: { value: 'Secret User A Draft' } });

    // Simulate logout advancing session epoch before unmount flush
    advanceSessionEpoch();

    await act(async () => {
      unmount();
    });

    expect(saveSpy).not.toHaveBeenCalled();
  });
});
