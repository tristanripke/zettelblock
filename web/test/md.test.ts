import { describe, expect, it } from 'vitest';
import { safeUrl } from '../src/ui/md';

describe('markdown view links (19.5)', () => {
  it('opens https links only', () => {
    expect(safeUrl('https://zettelblock.app/notes/')).toBe('https://zettelblock.app/notes/');
    expect(safeUrl('<https://zettelblock.app>')).toBe('https://zettelblock.app');
    expect(safeUrl('www.zettelblock.app')).toBe('https://www.zettelblock.app');
  });

  it('refuses every other scheme and relative targets', () => {
    expect(safeUrl('http://zettelblock.app')).toBeNull();
    expect(safeUrl('javascript:alert(1)')).toBeNull();
    expect(safeUrl('file:///C:/Windows/win.ini')).toBeNull();
    expect(safeUrl('\\\\server\\share')).toBeNull();
    expect(safeUrl('notes.md')).toBeNull();
    expect(safeUrl('https://a.example/ b')).toBeNull();
  });
});
