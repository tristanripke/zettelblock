// Focus regions of the window (19.2 Keyboard): F6 moves the focus to the next
// region, Shift+F6 to the previous one. The order follows the screen: the tab
// strip at the top, the editor, the first-start card at the bottom right.

export type Region = 'tabs' | 'editor' | 'firststart' | 'whatsnew';

/** The first-start card and the What's new card never show together (the second waits for the first). */
export const REGION_ORDER: readonly Region[] = ['tabs', 'editor', 'firststart', 'whatsnew'];

/**
 * The region that gets the focus. `available` holds the regions that exist now.
 * From a region that is not available (or no region), F6 goes to the editor.
 * Returns null when there is no other region to go to.
 */
export function nextRegion(available: ReadonlySet<Region>, current: Region | null, back: boolean): Region | null {
  const list = REGION_ORDER.filter((r) => available.has(r));
  if (list.length === 0) return null;
  const i = current ? list.indexOf(current) : -1;
  if (i < 0) return available.has('editor') ? 'editor' : list[0];
  if (list.length === 1) return null;
  return list[(i + (back ? list.length - 1 : 1)) % list.length];
}

/** F6 or Shift+F6, without other modifiers. */
export function isRegionKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'metaKey'>): boolean {
  return e.key === 'F6' && !e.ctrlKey && !e.altKey && !e.metaKey;
}
