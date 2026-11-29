// The pane tree. The Shell owns it and sends it in `tabState.layout`. The page draws it
// and sends the moves. This module has no DOM code. The page uses it to read the tree and to know, before an
// edge lights up, whether the Shell would take the move. The harness uses moveTab and removeTab as its fake
// Shell. A pane holds one or more tabs and shows one of them.

export type PaneSide = 'left' | 'right' | 'top' | 'bottom';

export interface PaneLeaf {
  type: 'pane';
  id: string;
  tabIds: string[];
  showing: string | null;
}

export interface PaneSplit {
  type: 'split';
  id: string;
  /** `row`: the children lie side by side. `column`: above each other. */
  dir: 'row' | 'column';
  sizes: number[];
  children: PaneNode[];
}

export type PaneNode = PaneLeaf | PaneSplit;

/** Up to 3 x 3 panes. */
export const MAX_ACROSS = 3;
export const MAX_DOWN = 3;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The `layout` of a `tabState`, or null when it is missing or wrong. A tab id shows once, and empty panes and splits drop out. */
export function parseLayout(v: unknown, seen = new Set<string>()): PaneNode | null {
  if (!isObj(v) || typeof v.id !== 'string' || v.id === '') return null;
  if (v.type === 'pane') {
    if (!Array.isArray(v.tabIds)) return null;
    const tabIds: string[] = [];
    for (const id of v.tabIds) {
      if (typeof id !== 'string' || seen.has(id)) continue;
      seen.add(id);
      tabIds.push(id);
    }
    if (tabIds.length === 0) return null;
    return { type: 'pane', id: v.id, tabIds, showing: typeof v.showing === 'string' && tabIds.includes(v.showing) ? v.showing : tabIds[0] };
  }
  if (v.type !== 'split' || (v.dir !== 'row' && v.dir !== 'column') || !Array.isArray(v.children)) return null;
  const rawSizes = Array.isArray(v.sizes) ? v.sizes : [];
  const children: PaneNode[] = [];
  const sizes: number[] = [];
  v.children.forEach((raw, i) => {
    const child = parseLayout(raw, seen);
    if (!child) return;
    children.push(child);
    const size = rawSizes[i];
    sizes.push(typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : 1);
  });
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  return { type: 'split', id: v.id, dir: v.dir, sizes, children };
}

/** The panes, from left to right and top to bottom. */
export function panesOf(node: PaneNode): PaneLeaf[] {
  return node.type === 'pane' ? [node] : node.children.flatMap(panesOf);
}

export function paneById(root: PaneNode, id: string): PaneLeaf | undefined {
  return panesOf(root).find((p) => p.id === id);
}

export function paneOfTab(root: PaneNode, tabId: string): PaneLeaf | undefined {
  return panesOf(root).find((p) => p.tabIds.includes(tabId));
}

/** All tabs, one pane after the other: the order of `tabState.tabs`. */
export function flatTabs(root: PaneNode): string[] {
  return panesOf(root).flatMap((p) => p.tabIds);
}

export function across(node: PaneNode): number {
  if (node.type === 'pane') return 1;
  const counts = node.children.map(across);
  return node.dir === 'row' ? counts.reduce((a, b) => a + b, 0) : Math.max(...counts);
}

export function down(node: PaneNode): number {
  if (node.type === 'pane') return 1;
  const counts = node.children.map(down);
  return node.dir === 'column' ? counts.reduce((a, b) => a + b, 0) : Math.max(...counts);
}

/** The panes whose tab bars lie in the title row: the panes that touch the top, from left to right. */
export function topPanes(node: PaneNode): PaneLeaf[] {
  if (node.type === 'pane') return [node];
  return node.dir === 'row' ? node.children.flatMap(topPanes) : topPanes(node.children[0]);
}

/** The panes that touch the right edge, or the left edge: a pane in the corner also holds the window buttons. */
export function edgePanes(node: PaneNode, edge: 'left' | 'right'): PaneLeaf[] {
  if (node.type === 'pane') return [node];
  if (node.dir === 'column') return node.children.flatMap((c) => edgePanes(c, edge));
  return edgePanes(edge === 'left' ? node.children[0] : node.children[node.children.length - 1], edge);
}

/** A divider that reaches the title row: the split, and the place of the divider between its children. */
export interface TopDivider {
  split: PaneSplit;
  /** The child after the divider. */
  index: number;
}

export function topDividers(node: PaneNode): TopDivider[] {
  if (node.type === 'pane') return [];
  if (node.dir === 'column') return topDividers(node.children[0]);
  return node.children.flatMap((child, i) => [...(i > 0 ? [{ split: node, index: i }] : []), ...topDividers(child)]);
}

/** The shape of the tree: the same text means that the panes and dividers stay where they are. */
export function shapeOf(node: PaneNode): string {
  return node.type === 'pane' ? node.id : `${node.id}:${node.dir}(${node.children.map(shapeOf).join(',')})`;
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Take a pane out of the tree. A split with one child left gives way to that child. */
function removePane(root: PaneNode, paneId: string): PaneNode | null {
  if (root.type === 'pane') return root.id === paneId ? null : root;
  const children: PaneNode[] = [];
  const sizes: number[] = [];
  root.children.forEach((child, i) => {
    const next = removePane(child, paneId);
    if (!next) return;
    // A child split in the same direction joins its parent, so the sizes stay simple.
    if (next.type === 'split' && next.dir === root.dir) {
      const total = next.sizes.reduce((a, b) => a + b, 0);
      children.push(...next.children);
      sizes.push(...next.sizes.map((s) => (s / total) * root.sizes[i]));
    } else {
      children.push(next);
      sizes.push(root.sizes[i]);
    }
  });
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  return { ...root, children, sizes };
}

/** A copy of the tree without the tab. Its pane then shows a neighbor, or goes away when it is empty. */
export function removeTab(root: PaneNode, tabId: string): PaneNode | null {
  const next = clone(root);
  const pane = paneOfTab(next, tabId);
  if (!pane) return next;
  const at = pane.tabIds.indexOf(tabId);
  pane.tabIds.splice(at, 1);
  if (pane.tabIds.length === 0) return removePane(next, pane.id);
  if (pane.showing === tabId) pane.showing = pane.tabIds[Math.min(at, pane.tabIds.length - 1)];
  return next;
}

/** Put a new pane beside `targetId`, in place. */
function splitBeside(node: PaneNode, targetId: string, side: PaneSide, pane: PaneLeaf, splitId: () => string): PaneNode {
  const dir = side === 'left' || side === 'right' ? 'row' : 'column';
  const after = side === 'right' || side === 'bottom';
  if (node.type === 'pane') {
    if (node.id !== targetId) return node;
    return { type: 'split', id: splitId(), dir, sizes: [1, 1], children: after ? [node, pane] : [pane, node] };
  }
  const at = node.children.findIndex((c) => c.type === 'pane' && c.id === targetId);
  if (at >= 0 && node.dir === dir) {
    const half = node.sizes[at] / 2;
    node.sizes[at] = half;
    node.children.splice(at + (after ? 1 : 0), 0, pane);
    node.sizes.splice(at + (after ? 1 : 0), 0, half);
    return node;
  }
  node.children = node.children.map((c) => splitBeside(c, targetId, side, pane, splitId));
  return node;
}

export interface MoveIds {
  pane(): string;
  split(): string;
}

/**
 * A copy of the tree after a move, or null when the move is not possible: `side` null joins the pane at
 * `index` (the end without one), a side makes a new pane there. A tab alone in its pane cannot split that
 * pane, and a move past the limit is refused.
 */
export function moveTab(root: PaneNode, tabId: string, paneId: string, side: PaneSide | null, index: number | undefined, ids: MoveIds): PaneNode | null {
  const from = paneOfTab(root, tabId);
  const target = paneById(root, paneId);
  if (!from || !target) return null;
  if (side === null) {
    const next = clone(root);
    const source = paneById(next, from.id)!;
    const dest = paneById(next, paneId)!;
    const old = source.tabIds.indexOf(tabId);
    source.tabIds.splice(old, 1);
    let at = index ?? dest.tabIds.length;
    if (source === dest && index !== undefined && index > old) at--;
    dest.tabIds.splice(Math.max(0, Math.min(at, dest.tabIds.length)), 0, tabId);
    dest.showing = tabId;
    if (source === dest) return next;
    if (source.tabIds.length === 0) return removePane(next, source.id);
    if (source.showing === tabId) source.showing = source.tabIds[Math.min(old, source.tabIds.length - 1)];
    return next;
  }
  if (from.id === paneId && from.tabIds.length === 1) return null;
  const without = removeTab(root, tabId);
  if (!without || !paneById(without, paneId)) return null;
  const pane: PaneLeaf = { type: 'pane', id: ids.pane(), tabIds: [tabId], showing: tabId };
  const next = splitBeside(without, paneId, side, pane, ids.split);
  return across(next) <= MAX_ACROSS && down(next) <= MAX_DOWN ? next : null;
}

const PREDICT_IDS: MoveIds = { pane: () => '_new', split: () => '_split' };

/**
 * True when the Shell takes this split: the page lights up only such an edge. `tabId` null: something from
 * outside the window, so no pane loses a tab.
 */
export function canSplit(root: PaneNode, tabId: string | null, paneId: string, side: PaneSide): boolean {
  if (tabId !== null) return moveTab(root, tabId, paneId, side, undefined, PREDICT_IDS) !== null;
  const withNew = clone(root);
  const target = paneById(withNew, paneId);
  if (!target) return false;
  target.tabIds.push('_outside');
  return moveTab(withNew, '_outside', paneId, side, undefined, PREDICT_IDS) !== null;
}
