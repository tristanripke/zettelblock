import { describe, expect, it } from 'vitest';
import {
  controlsLayout,
  customTitleBar,
  doubleClickAction,
  dropIndex,
  revealLabel,
  revealScroll,
  showLeaf,
  squareCorners,
  tabForDigit,
  tableItem,
  tabTooltip,
} from '../src/ui/chromemodel';
import { DEFAULT_WINDOW_STATE, parseWindowState, type TabInfo, type WindowState } from '../src/ui/state';

const win = (patch: Partial<WindowState> = {}): WindowState => ({ ...DEFAULT_WINDOW_STATE, ...patch });
const yaru = parseWindowState({ buttonLayout: { side: 'right', buttons: ['minimize', 'maximize', 'close'], style: 'yaru' } });
const neutralLeft = parseWindowState({ buttonLayout: { side: 'left', buttons: ['close', 'minimize', 'maximize'], style: 'neutral' } });
const tab = (patch: Partial<TabInfo> = {}): TabInfo => ({
  tabId: 't1',
  path: 'C:\\notes\\plan.md',
  title: 'plan.md',
  dirty: false,
  active: true,
  deletedOnDisk: false,
  mode: 'markdown',
  tooLarge: false,
  ...patch,
});

describe('window controls (19.3)', () => {
  it('Windows: the three buttons on the right', () => {
    expect(controlsLayout('windows', win())).toEqual({ side: 'right', buttons: ['minimize', 'maximize', 'close'], style: 'windows' });
  });

  it('macOS and the Linux system title bar: none in the page', () => {
    expect(controlsLayout('macos', win()).side).toBeNull();
    expect(controlsLayout('linux', win({ titleBar: 'system' })).side).toBeNull();
  });

  it('Linux: side, order, and style from buttonLayout', () => {
    expect(controlsLayout('linux', yaru)).toEqual({ side: 'right', buttons: ['minimize', 'maximize', 'close'], style: 'yaru' });
    expect(controlsLayout('linux', neutralLeft)).toEqual({ side: 'left', buttons: ['close', 'minimize', 'maximize'], style: 'neutral' });
  });

  it('squares the corners when maximized, tiled, or full screen', () => {
    expect(squareCorners(win())).toBe(false);
    expect(squareCorners(win({ maximized: true }))).toBe(true);
    expect(squareCorners(win({ tiled: true }))).toBe(true);
    expect(squareCorners(win({ fullscreen: true }))).toBe(true);
  });
});

describe('the leaf and the drag area (19.2)', () => {
  it('follows the platform rules', () => {
    expect(showLeaf(null, 'windows', win())).toBe(true);
    expect(showLeaf(null, 'macos', win())).toBe(false);
    expect(showLeaf(null, 'linux', yaru)).toBe(false);
    expect(showLeaf(true, 'linux', yaru)).toBe(true);
    expect(showLeaf(true, 'linux', win({ titleBar: 'system' }))).toBe(false);
  });

  it('has no drag area with the system title bar', () => {
    expect(customTitleBar(win())).toBe(true);
    expect(customTitleBar(win({ titleBar: 'system' }))).toBe(false);
  });

  it('turns a double-click into the action of windowState.doubleClick', () => {
    expect(doubleClickAction(win({ doubleClick: 'maximize' }))).toEqual({ action: 'maximize' });
    expect(doubleClickAction(win({ doubleClick: 'maximize', maximized: true }))).toEqual({ action: 'restore' });
    expect(doubleClickAction(win({ doubleClick: 'minimize' }))).toEqual({ action: 'minimize' });
    expect(doubleClickAction(win({ doubleClick: 'menu' }))).toEqual({ action: 'showMenu' });
    expect(doubleClickAction(win({ doubleClick: 'none' }))).toBeNull();
  });
});

describe('tabs (19.2, 17.3)', () => {
  it('shows the path, the view mode, and the disk state in the tooltip', () => {
    expect(tabTooltip(tab())).toBe('C:\\notes\\plan.md\nMarkdown view');
    expect(tabTooltip(tab({ path: null, title: 'Untitled', mode: 'plain' }))).toBe('Untitled\nPlain text view');
    expect(tabTooltip(tab({ mode: 'plain', tooLarge: true, deletedOnDisk: true }))).toBe('C:\\notes\\plan.md\nPlain text view\nToo large for the table view\nDeleted on disk');
  });

  it('names the reveal item by platform', () => {
    expect(revealLabel('windows')).toBe('Reveal in Explorer');
    expect(revealLabel('macos')).toBe('Show in Finder');
    expect(revealLabel('linux')).toBe('Show in folder');
  });

  it('turns the Table item on for CSV and TSV only, off when too large', () => {
    expect(tableItem(tab())).toEqual({ enabled: false, label: 'Table' });
    expect(tableItem(tab({ path: '/data/a.csv' }))).toEqual({ enabled: true, label: 'Table' });
    expect(tableItem(tab({ path: '/data/a.tsv', tooLarge: true }))).toEqual({ enabled: false, label: 'Table (file too large)' });
  });

  it('moves a dragged tab past a neighbor when the pointer crosses its center', () => {
    const centers = [50, 150, 250, 350];
    expect(dropIndex(centers, 0, 60)).toBe(0);
    expect(dropIndex(centers, 0, 151)).toBe(1);
    expect(dropIndex(centers, 0, 1000)).toBe(3);
    expect(dropIndex(centers, 3, 149)).toBe(1);
    expect(dropIndex(centers, 2, -10)).toBe(0);
  });

  it('scrolls only as far as needed to show a tab', () => {
    expect(revealScroll(0, 300, 100, 120)).toBe(0);
    expect(revealScroll(0, 300, 400, 120)).toBe(220);
    expect(revealScroll(500, 300, 200, 120)).toBe(200);
  });

  it('maps Ctrl+1 to Ctrl+8 to a position and Ctrl+9 to the last tab', () => {
    const order = ['a', 'b', 'c'];
    expect(tabForDigit(order, 1)).toBe('a');
    expect(tabForDigit(order, 3)).toBe('c');
    expect(tabForDigit(order, 5)).toBeNull();
    expect(tabForDigit(order, 9)).toBe('c');
    expect(tabForDigit([], 1)).toBeNull();
  });
});
