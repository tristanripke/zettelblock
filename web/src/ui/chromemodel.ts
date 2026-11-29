// The rules of the chrome row (ARCHITECTURE.md 19.2, 19.3) without DOM code,
// so Vitest can test them: which window controls show and where, the leaf,
// the tab tooltip, the drop place of a dragged tab, the scroll to reveal a
// tab, and the double-click on the drag area.
import { canShowTable, fileTypeOf } from '../modes';
import type { PaneSide } from '../panes';
import { leafShown } from './settings/model';
import type { ButtonName, ButtonStyle, Platform, TabInfo, WindowState } from './state';
import { t } from '../i18n';

export const STRIP_HEIGHT = 40;
export const TAB_MIN = 96;
export const TAB_MAX = 220;
/** A drag of a tab starts after this many pixels (19.2). */
export const DRAG_START = 4;

export interface ControlsLayout {
  /** Where the buttons sit, or null when the page draws none (macOS, the Linux system title bar). */
  side: 'left' | 'right' | null;
  buttons: ButtonName[];
  style: ButtonStyle;
}

/** The window controls that the page draws (19.3). */
export function controlsLayout(platform: Platform, w: WindowState): ControlsLayout {
  if (platform === 'macos' || w.titleBar === 'system') return { side: null, buttons: [], style: 'windows' };
  if (platform === 'windows') return { side: 'right', buttons: ['minimize', 'maximize', 'close'], style: 'windows' };
  const layout = w.buttonLayout ?? { side: 'right' as const, buttons: ['minimize', 'maximize', 'close'] as ButtonName[], style: 'neutral' as const };
  return { side: layout.side, buttons: layout.buttons, style: layout.style };
}

/** True when the page draws the drag area and the leaf room: not with the Linux system title bar. */
export function customTitleBar(w: WindowState): boolean {
  return w.titleBar !== 'system';
}

export function showLeaf(showLogo: boolean | null, platform: Platform, w: WindowState): boolean {
  return leafShown(showLogo, platform, w.buttonLayout?.style ?? null, w.titleBar);
}

/** The square corners of the window: maximized, tiled, or full screen (19.3, Linux). */
export function squareCorners(w: WindowState): boolean {
  return w.maximized || w.tiled || w.fullscreen;
}

const MODE_NAMES: Record<TabInfo['mode'], string> = { get markdown() {
    return t('ui.chromemodel.markdown_view');
  }, get plain() {
    return t('ui.chromemodel.plain_text_view');
  }, get table() {
    return t('ui.chromemodel.table_view');
  } };

/** The tooltip of a tab: the path (or the title), the view mode, and "Deleted on disk" (19.2, 17.3). */
export function tabTooltip(tab: TabInfo): string {
  const lines = [tab.path ?? tab.title, MODE_NAMES[tab.mode]];
  if (tab.tooLarge) lines.push(t('ui.chromemodel.too_large_for_the_table'));
  if (tab.deletedOnDisk) lines.push(t('ui.chromemodel.deleted_on_disk'));
  return lines.join('\n');
}

/** The text of the "reveal" item of the tab menu, by platform (19.2). */
export function revealLabel(platform: Platform): string {
  return platform === 'windows' ? t('ui.chromemodel.reveal_in_explorer') : platform === 'macos' ? t('ui.chromemodel.show_in_finder') : t('ui.chromemodel.show_in_folder');
}

/** The state of the Table item of "View as" (17.3). */
export function tableItem(tab: TabInfo): { enabled: boolean; label: string } {
  if (!canShowTable(fileTypeOf(tab.path))) return { enabled: false, label: t('ui.chromemodel.table') };
  if (tab.tooLarge) return { enabled: false, label: t('ui.chromemodel.table_file_too_large') };
  return { enabled: true, label: t('ui.chromemodel.table') };
}

/**
 * The index where a dragged tab lands. `centers` are the centers of all tabs in strip order,
 * `from` is the index of the dragged tab, `x` the pointer. The tab moves past a neighbor when
 * the pointer crosses the center of that neighbor.
 */
export function dropIndex(centers: readonly number[], from: number, x: number): number {
  let index = from;
  while (index > 0 && x < centers[index - 1]) index--;
  while (index < centers.length - 1 && x > centers[index + 1]) index++;
  return index;
}

/** The moves of the tab menu, the same as the edges of a drag. */
export const SPLIT_MENU: readonly { side: PaneSide; key: string }[] = [
  { side: 'right', key: 'ui.tabstrip.split_right' },
  { side: 'left', key: 'ui.tabstrip.split_left' },
  { side: 'top', key: 'ui.tabstrip.split_up' },
  { side: 'bottom', key: 'ui.tabstrip.split_down' },
];

/** The gap between tabs at the pointer, 0 to the number of tabs. `centers` are the centers of the tabs in strip order. */
export function insertIndex(centers: readonly number[], x: number): number {
  return centers.filter((center) => x > center).length;
}

/** The scroll position that shows a tab fully, or the same position when it shows already. */
export function revealScroll(scrollLeft: number, viewWidth: number, tabLeft: number, tabWidth: number): number {
  if (tabLeft < scrollLeft) return Math.max(0, tabLeft);
  if (tabLeft + tabWidth > scrollLeft + viewWidth) return tabLeft + tabWidth - viewWidth;
  return scrollLeft;
}

export type DoubleClickAction = { action: 'maximize' | 'restore' | 'minimize' } | { action: 'showMenu' } | null;

/** What a double-click on the drag area sends (19.2): it follows windowState.doubleClick. */
export function doubleClickAction(w: WindowState): DoubleClickAction {
  switch (w.doubleClick) {
    case 'maximize':
      return { action: w.maximized ? 'restore' : 'maximize' };
    case 'minimize':
      return { action: 'minimize' };
    case 'menu':
      return { action: 'showMenu' };
    default:
      return null;
  }
}

/** The tab that Ctrl+1 to Ctrl+9 selects: 1 to 8 by position, 9 the last tab (13.1). */
export function tabForDigit(order: readonly string[], digit: number): string | null {
  if (order.length === 0 || digit < 1 || digit > 9) return null;
  if (digit === 9) return order[order.length - 1];
  return order[digit - 1] ?? null;
}
