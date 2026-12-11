// @vitest-environment happy-dom
// The What's new modal (ui/whatsnew.ts, ARCHITECTURE.md 19.5) leaves the window frame usable and undimmed: the backdrop
// starts below the title row, the title row and the resize edges stay out of the inert page, and the row blocks only
// its tabs and buttons (tabParts in ui/chrome.ts).
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setLanguage } from '../src/i18n';
import { tabParts } from '../src/ui/chrome';
import { onHost } from '../src/ui/store';
import { setReleaseNotesForTest, WhatsNewCard, type ModalFrame } from '../src/ui/whatsnew';

beforeAll(() => {
  setLanguage('en');
  setReleaseNotesForTest({ 'notes/9.9.0.en.md': '---\nversion: 9.9.0\ndate: 2026-01-02\nprivacy_changed: false\n---\n\n- A change.\n' });
  onHost({ platform: 'windows', version: '9.9.0' });
});
afterEach(() => {
  document.body.replaceChildren();
});

/** A title row as Chrome draws it: a tab strip, the + button and a drag area in a bar, the cog, the window controls. */
function titleRow(): HTMLElement {
  const row = document.createElement('header');
  row.className = 'zb-chrome';
  row.innerHTML =
    '<div class="zb-leaf"></div>' +
    '<div class="zb-bars"><div class="zb-bar"><div class="zb-strip"><button class="zb-tab">notes.md</button></div>' +
    '<button class="zb-new">+</button><div class="zb-drag"></div></div></div>' +
    '<button class="zb-cog">Settings</button><div class="zb-controls"><button class="zb-close">Close</button></div>';
  return row;
}

/** The page: the title row (in a wrapper when asked), the app and the resize edges, with a frame like Chrome's. */
function page(wrapped: boolean) {
  const row = titleRow();
  const app = document.createElement('main');
  const edges = document.createElement('div');
  edges.className = 'zb-edges';
  if (wrapped) {
    const wrapper = document.createElement('div');
    const side = document.createElement('aside');
    wrapper.append(side, row);
    document.body.append(wrapper, app, edges);
  } else document.body.append(row, app, edges);
  const frame: ModalFrame = {
    frameElements: () => [row, edges],
    frameBottom: () => 32,
    blockTabs: (on) => tabParts(row).forEach((el) => (el.inert = on)),
  };
  const card = new WhatsNewCard({ container: app, onClose: () => {}, blocked: () => false, frame });
  return { row, app, edges, card };
}

describe('the What\'s new modal and the window frame', () => {
  it('starts the backdrop below the title row', () => {
    const { card } = page(false);
    expect(card.open()).toBe(true);
    expect(card.backdrop.style.top).toBe('32px');
  });

  it('keeps the title row and the resize edges usable, and makes the app inert', () => {
    const { row, app, edges, card } = page(false);
    card.open();
    expect([row.inert, edges.inert, app.inert]).toEqual([false, false, true]);
    expect(row.querySelector<HTMLElement>('.zb-close')!.closest('[inert]')).toBeNull();
    expect(row.querySelector<HTMLElement>('.zb-drag')!.closest('[inert]')).toBeNull();
  });

  it('blocks the tabs, the + button and the cog of the title row while it shows, and frees them when it closes', () => {
    const { row, card } = page(false);
    const blocked = () => ['.zb-tab', '.zb-new', '.zb-cog'].map((s) => row.querySelector<HTMLElement>(s)!.closest('[inert]') !== null);
    card.open();
    expect(blocked()).toEqual([true, true, true]);
    card.close();
    expect(blocked()).toEqual([false, false, false]);
    expect(row.querySelectorAll('[inert]')).toHaveLength(0);
  });

  it('makes the rest of a wrapper inert when the title row sits inside it', () => {
    const { row, card } = page(true);
    card.open();
    const wrapper = row.parentElement!;
    expect([wrapper.inert, wrapper.querySelector('aside')!.inert, row.inert]).toEqual([false, true, false]);
  });

  it('covers the whole window without a frame, as before', () => {
    const app = document.createElement('main');
    const other = document.createElement('div');
    document.body.append(other, app);
    const card = new WhatsNewCard({ container: app, onClose: () => {}, blocked: () => false });
    card.open();
    expect(parseFloat(card.backdrop.style.top || '0')).toBe(0);
    expect([other.inert, app.inert, card.backdrop.inert]).toEqual([true, true, false]);
  });
});

describe('the parts of the title row that a modal blocks', () => {
  it('are the tab strip, the + button and the cog, not the drag area, the logo or the window controls', () => {
    const row = titleRow();
    expect(tabParts(row).map((el) => el.className)).toEqual(['zb-strip', 'zb-new', 'zb-cog']);
  });
});
