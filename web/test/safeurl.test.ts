import { describe, expect, it } from 'vitest';
import { absoluteHref, safeHref } from '../src/md/safeurl';

const TAB = String.fromCharCode(9);
const NL = String.fromCharCode(10);
const NUL = String.fromCharCode(0);
const BS = String.fromCharCode(8);

describe('safe link addresses', () => {
  it('keeps http, https, mailto and relative addresses', () => {
    expect(safeHref('https://zettelblock.app/a?b#c')).toBe('https://zettelblock.app/a?b#c');
    expect(safeHref('mailto:hello@zettelblock.app')).toBe('mailto:hello@zettelblock.app');
    expect(safeHref('notes.md#intro')).toBe('notes.md#intro');
    expect(safeHref('./a/b:c.md')).toBe('./a/b:c.md');
    expect(safeHref('<https://zettelblock.app/a b>')).toBe('https://zettelblock.app/a b');
  });

  it('refuses other schemes, also with tabs, line breaks, spaces or controls in them', () => {
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref(`java${TAB}script:alert(1)`)).toBeNull();
    expect(safeHref(`<java${TAB}script:alert(1)>`)).toBeNull();
    expect(safeHref(`java${NL}script:alert(1)`)).toBeNull();
    expect(safeHref(`  javascript:alert(1)`)).toBeNull();
    expect(safeHref(`${NUL}javascript:alert(1)`)).toBeNull();
    expect(safeHref(`jav${BS}ascript:alert(1)`)).toBeNull();
    expect(safeHref('data:text/html,<script>')).toBeNull();
    expect(safeHref('vbscript:x')).toBeNull();
  });

  it('keeps only absolute addresses for a paste', () => {
    expect(absoluteHref('https://zettelblock.app')).toBe('https://zettelblock.app');
    expect(absoluteHref('notes.md')).toBeNull();
    expect(absoluteHref('/path/on/the/site')).toBeNull();
  });
});
