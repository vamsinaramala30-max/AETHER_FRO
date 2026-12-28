import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PageEditor, sanitizeRichHtml, isSafeUrl, buildAttachmentHtml } from '../knowledge/notes/components/PageEditor';

describe('PageEditor XSS sanitizer (P0-09)', () => {
  it('strips script tags, event handlers, iframes, svgs, and dangerous URLs', () => {
    const dirty = [
      '<script>alert(1)</script>',
      '<img src="x" onerror="alert(2)">',
      '<a href="javascript:alert(3)" onclick="alert(4)">Click</a>',
      '<iframe src="https://evil.example"></iframe>',
      '<svg onload="alert(5)"></svg>',
      '<div style="background:url(javascript:alert(6))">Safe text</div>',
    ].join('');

    const clean = sanitizeRichHtml(dirty);
    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/onerror/i);
    expect(clean).not.toMatch(/onclick/i);
    expect(clean).not.toMatch(/javascript:/i);
    expect(clean).not.toMatch(/<iframe/i);
    expect(clean).not.toMatch(/<svg/i);
    expect(clean).toContain('Safe text');
    expect(clean).toContain('Click');
  });

  it('blocks CSS escape sequences, unsafe style properties, and keeps only allowlisted styles', () => {
    const dirty = [
      '<table style="border-collapse:collapse; margin:8px 0; position:fixed; z-index:9999; background:url(https://evil.example)">',
      '<tbody><tr>',
      '<td style="border:1px solid var(--notes-border); padding:6px 10px; \\75 rl(https://evil.example)">Cell</td>',
      '<td style="padding:6px; ur\\l(javascript:alert(1)); border:1px solid red">Cell2</td>',
      '<td style="margin:4px; /*comment*/ padding:2px">Cell3</td>',
      '<td style="position:fixed; inset:0">Cell4</td>',
      '</tr></tbody></table>',
    ].join('');

    const clean = sanitizeRichHtml(dirty);
    expect(clean).toContain('border-collapse: collapse');
    expect(clean).toContain('margin: 8px 0');
    expect(clean).not.toMatch(/position\s*:/i);
    expect(clean).not.toMatch(/z-index/i);
    expect(clean).not.toMatch(/inset\s*:/i);
    expect(clean).not.toMatch(/background/i);
    expect(clean).not.toMatch(/\\75|ur\\l/i);
    expect(clean).not.toMatch(/url\(/i);
    expect(clean).not.toMatch(/javascript:/i);
    // Any style attribute containing backslash or comment is dropped completely
    const doc = new DOMParser().parseFromString(clean, 'text/html');
    const tds = doc.querySelectorAll('td');
    expect(tds[0].getAttribute('style')).toBeNull();
    expect(tds[1].getAttribute('style')).toBeNull();
    expect(tds[2].getAttribute('style')).toBeNull();
    expect(tds[3].getAttribute('style')).toBeNull();
  });

  it('forces type="checkbox" on all INPUT elements including missing or dangerous types', () => {
    const dirty = [
      '<input>',
      '<input type="text" autofocus onfocus="alert(1)">',
      '<input type="password" value="secret">',
      '<input type="file">',
      '<input type="checkbox" checked style="margin-right:6px; position:fixed">',
    ].join('');

    const clean = sanitizeRichHtml(dirty);
    const doc = new DOMParser().parseFromString(clean, 'text/html');
    const inputs = doc.querySelectorAll('input');
    expect(inputs).toHaveLength(5);
    inputs.forEach((inp) => {
      expect(inp.getAttribute('type')).toBe('checkbox');
      expect(inp.getAttribute('onfocus')).toBeNull();
      expect(inp.getAttribute('autofocus')).toBeNull();
      expect(inp.getAttribute('value')).toBeNull();
    });
    expect(inputs[4].getAttribute('style')).toBe('margin-right: 6px');
    expect(inputs[4].hasAttribute('checked')).toBe(true);
  });

  it('escapes attachment HTML filenames and encodes file IDs safely', () => {
    const html = buildAttachmentHtml({
      id: 'id/../../evil?x=1',
      filename: '<img src=x onerror=alert(1)> report.pdf',
    });
    expect(html).toContain('/api/v1/uploads/id%2F..%2F..%2Fevil%3Fx%3D1/preview');
    expect(html).not.toMatch(/<img/i);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; report.pdf');
  });

  it('preserves safe rich-text formatting and forces safe rel on target=_blank links', () => {
    const html = '<h1>Title</h1><p><strong>Bold</strong> and <em>italic</em></p><a href="https://example.com" target="_blank" rel="opener">Link</a><ul><li>Item</li></ul>';
    const clean = sanitizeRichHtml(html);
    expect(clean).toContain('<h1>Title</h1>');
    expect(clean).toContain('<strong>Bold</strong>');
    expect(clean).toContain('<em>italic</em>');
    expect(clean).toContain('href="https://example.com"');
    expect(clean).toContain('rel="noopener noreferrer"');
    expect(clean).toContain('<li>Item</li>');
  });

  it('sanitizes formattedContent when PageEditor mounts', () => {
    render(
      React.createElement(PageEditor, {
        page: {
          id: 'p-1',
          notebookId: 'nb-1',
          sectionId: 'sec-1',
          title: 'Test Note',
          content: 'Fallback',
          formattedContent: '<p style="position:fixed">Hello</p><script>window.__xss=1</script><input type="file">',
          isFavorite: false,
          order: 0,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        } as any,
        onSaved: vi.fn(),
        onDeleted: vi.fn(),
      }),
    );
    const editor = screen.getByRole('textbox', { name: 'Page content' });
    expect(editor.innerHTML).not.toMatch(/<script/i);
    expect(editor.innerHTML).not.toMatch(/position/i);
    expect(editor.querySelector('input')?.getAttribute('type')).toBe('checkbox');
    expect(editor.textContent).toContain('Hello');
  });

  it('isSafeUrl allows only http, https, mailto, and single-slash relative paths', () => {
    expect(isSafeUrl('https://example.com')).toBe(true);
    expect(isSafeUrl('http://example.com')).toBe(true);
    expect(isSafeUrl('mailto:test@example.com')).toBe(true);
    expect(isSafeUrl('/api/v1/uploads/123/preview')).toBe(true);
    expect(isSafeUrl('//evil.example.com')).toBe(false);
    expect(isSafeUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
  });
});
