// The panes of the window. The Shell owns the tree and sends it in `tabState.layout`, and this
// module draws it, keeps each document in the body of its pane, runs the dividers and the tab drag, and sends
// the moves. A pane that touches the top has its tab bar in the title row (chrome.ts). A lower pane has it at
// its own top. With one pane, the title row is the tab bar, with no box of its own.
import type { Doc } from '../doc';
import { canSplit, panesOf, paneById, paneOfTab, shapeOf, topDividers, topPanes, type PaneNode, type PaneSide, type PaneSplit, type TopDivider } from '../panes';
import { insertIndex } from './chromemodel';
import { h } from '../widgets/dom';
import { TabStrip } from './tabstrip';
import { onUi, reportTabOrder, shellCall, ui } from './store';
import type { ShellError } from '../shell';
import { t } from '../i18n';
import './panes.css';

/** The smallest pane, in px. A pane that holds the window buttons or the leaf also needs their width. */
const MIN_WIDTH = 170;
const MIN_HEIGHT = 110;
/**
 * Below this width of the page, only the active pane shows, and the others return when there is room. A window
 * also collapses when the smallest panes do not fit (updateCollapsed).
 */
const COLLAPSE_BELOW = 720;
/** The outer part of a pane body that makes a new pane. The rest joins the pane. */
const EDGE_ZONE = 0.25;
/** A highlight leaves the page after its fade (panes.css). */
const ZONE_FADE_MS = 200;

/** Where a drag at a point would land: a new pane at a side, or a place in a pane. */
export type DropTarget =
  | { kind: 'split'; paneId: string; side: PaneSide; rect: DOMRect }
  | { kind: 'join'; paneId: string; index?: number; rect: DOMRect }
  | { kind: 'bar'; paneId: string; index: number; markX: number; rect: DOMRect };

export interface PaneHostOptions {
  container: HTMLElement;
  docs: ReadonlyMap<string, Doc>;
  /** The document of the last `show`. A new tab can show before the tabState that names it. */
  activeDoc(): string | null;
  /** The user went to another pane: this document is now the active one. */
  onFocusTab(tabId: string): void;
  /** The panes moved or changed size. */
  onLayout(): void;
  /** The tab bars of the title row changed. */
  onRowChange(): void;
  /** Esc on a lower tab bar. */
  focusEditor(): void;
  /** The width in the title row that the leaf (left) and the window buttons (right) take. */
  rowReserve(): { left: number; right: number };
}

interface PaneView {
  id: string;
  el: HTMLElement;
  /** The tab bar at the top of a lower pane. It is empty for a pane in the title row. */
  bar: HTMLElement;
  body: HTMLElement;
  strip: TabStrip;
}

function plusIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M8 3.5v9M3.5 8h9');
  svg.appendChild(path);
  return svg;
}

export class PaneHost {
  readonly el: HTMLElement;
  private readonly views = new Map<string, PaneView>();
  private shape = '';
  private splitEls = new Map<string, HTMLElement[]>();
  private collapsed = false;
  private resizingSplit: string | null = null;
  private rowBars = new Map<string, HTMLElement>();
  private barArea: HTMLElement | null = null;
  private rowDividerEls: { el: HTMLElement; divider: TopDivider }[] = [];
  private rowEl: HTMLElement | null = null;
  private readonly observer: ResizeObserver;

  /* The tab drag. */
  private dragTab: string | null = null;
  private dropTarget: DropTarget | null = null;
  private zone: HTMLElement | null = null;
  private zoneRect: DOMRect | null = null;
  private readonly mark = h('div', { class: 'zb-drop-mark' });
  private readonly ghost = h('div', { class: 'zb-drag-ghost', hidden: true });
  private readonly onDragKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    this.cancelDrag();
  };
  private cancelStrip: (() => void) | null = null;

  constructor(private readonly options: PaneHostOptions) {
    this.el = h('div', { class: 'zb-panes' });
    options.container.appendChild(this.el);
    document.body.append(this.mark, this.ghost);
    this.observer = new ResizeObserver(() => this.onResize());
    this.observer.observe(options.container);
    this.render();
    onUi((topic) => {
      if (topic === 'tabs') this.render();
    });
  }

  /* The tree on the page. */

  /** Draw the tree of the last tabState. Each document goes to the body of its pane. */
  render() {
    const tree = ui.tabs.tree();
    const panes = panesOf(tree);
    for (const pane of panes) if (!this.views.has(pane.id)) this.views.set(pane.id, this.makeView(pane.id));
    const shape = shapeOf(tree);
    const focusedPane = this.view(ui.tabs.focusedPaneId) ?? this.views.get(panes[0].id)!;
    const targets = [...this.options.docs.entries()].map(([id, doc]) => ({ doc, body: this.view(paneOfTab(tree, id)?.id)?.body ?? focusedPane.body }));
    const reshaped = shape !== this.shape;
    const moving = reshaped || targets.some((t) => t.doc.host.parentElement !== t.body);
    // A moved element loses its scroll place and the focus.
    const views = moving ? [...this.options.docs.values()].map((d) => d.view) : [];
    const snapshots = views.map((v) => v.scrollSnapshot());
    const focused = moving && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (reshaped) {
      this.shape = shape;
      this.splitEls.clear();
      // A pane keeps its element across shapes. Its size and minimum belonged to its old split: a pane left alone
      // with flex 0.85 filled only 85 % of the window.
      // applySizes and applyMinimums set them again for each pane that is in a split now.
      for (const view of this.views.values()) {
        view.el.style.removeProperty('flex');
        view.el.style.removeProperty('min-width');
        view.el.style.removeProperty('min-height');
      }
      this.el.replaceChildren(this.build(tree));
    }
    for (const t of targets) if (t.doc.host.parentElement !== t.body) t.body.appendChild(t.doc.host);
    if (moving) {
      views.forEach((v, i) => {
        v.dispatch({ effects: snapshots[i] });
        v.requestMeasure();
      });
      if (focused && document.activeElement !== focused && focused.isConnected) focused.focus({ preventScroll: true });
    }
    // A closed pane goes after its documents have left it.
    for (const [id, view] of this.views) {
      if (panes.some((p) => p.id === id)) continue;
      view.strip.dispose();
      view.el.remove();
      this.views.delete(id);
      this.observer.unobserve(view.el);
    }
    this.applySizes(tree);
    this.applyMinimums(tree);
    this.updateCollapsed();
    this.refresh();
  }

  private makeView(id: string): PaneView {
    const body = h('div', { class: 'zb-pane-body' });
    const strip = new TabStrip(id, this);
    const bar = h('div', { class: 'zb-pane-bar', hidden: true });
    bar.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || (e.target as HTMLElement).classList.contains('zb-rename')) return;
      e.preventDefault();
      this.options.focusEditor();
    });
    const el = h('div', { class: 'zb-pane', 'data-pane': id }, bar, body);
    // Going into a pane makes it the active one. The pointer comes first: a click must not wait for the focus.
    el.addEventListener('pointerdown', () => this.focusPane(id), true);
    el.addEventListener('focusin', () => this.focusPane(id));
    this.observer.observe(el);
    return { id, el, bar, body, strip };
  }

  private view(id: string | null | undefined): PaneView | undefined {
    return id ? this.views.get(id) : undefined;
  }

  private build(node: PaneNode): HTMLElement {
    if (node.type === 'pane') return this.views.get(node.id)!.el;
    const kids = node.children.map((child) => this.build(child));
    const el = h('div', { class: `zb-split is-${node.dir}` });
    kids.forEach((kid, i) => {
      if (i > 0) el.append(this.makeDivider(node, i));
      el.append(kid);
    });
    this.splitEls.set(node.id, kids);
    return el;
  }

  private makeDivider(split: PaneSplit, index: number): HTMLElement {
    return h('div', {
      class: 'zb-divider',
      'aria-hidden': 'true',
      on: {
        pointerdown: (e) => this.startResize(e as PointerEvent, split.id, index),
        dblclick: () => this.resetSizes(split.id),
      },
    });
  }

  private applySizes(node: PaneNode) {
    if (node.type === 'pane') return;
    const kids = this.splitEls.get(node.id);
    if (kids && node.id !== this.resizingSplit) kids.forEach((kid, i) => (kid.style.flex = `${node.sizes[i]} 1 0`));
    node.children.forEach((child) => this.applySizes(child));
  }

  /** No pane gets smaller than its minimum, also when the window shrinks or the sizes come from an earlier session. */
  private applyMinimums(node: PaneNode) {
    if (node.type === 'pane') return;
    this.splitEls.get(node.id)?.forEach((kid, i) => {
      kid.style.minWidth = `${this.minSize(node.children[i], true)}px`;
      kid.style.minHeight = `${this.minSize(node.children[i], false)}px`;
    });
    node.children.forEach((child) => this.applyMinimums(child));
  }

  /** Make a tab the active one, show it, and report the change to the Shell. A tab that is active already stays. */
  activateTab(tabId: string) {
    if (!ui.tabs.activate(tabId)) return;
    this.refresh();
    void reportTabOrder();
  }

  /** Draw the tab bars and show the document of each pane again. Nothing moves. */
  refresh() {
    const focusedId = ui.tabs.focusedPaneId;
    const row = this.rowPanes();
    for (const view of this.views.values()) {
      const inRow = row.includes(view.id);
      view.el.classList.toggle('is-solo', this.collapsed && view.id === focusedId);
      view.el.classList.toggle('is-focused', view.id === focusedId);
      view.strip.el.classList.toggle('is-focused', view.id === focusedId);
      view.bar.hidden = inRow;
      if (!inRow && view.strip.el.parentElement !== view.bar) view.bar.replaceChildren(view.strip.el, this.newSheetButton(view.id));
      view.strip.render();
    }
    this.updateDocs();
    this.syncRow();
  }

  /** Each pane shows one document. A tab that the tree does not name yet shows in the focused pane. */
  private updateDocs() {
    const tree = ui.tabs.tree();
    const visible = new Set(panesOf(tree).map((p) => p.showing));
    const active = this.options.activeDoc();
    if (active && this.options.docs.has(active) && !paneOfTab(tree, active)) {
      visible.delete(paneById(tree, ui.tabs.focusedPaneId)?.showing ?? null);
      visible.add(active);
    }
    for (const [id, doc] of this.options.docs) {
      const showing = visible.has(id);
      if (showing === doc.host.classList.contains('is-active')) continue;
      if (showing) doc.show();
      else doc.hide();
    }
    for (const id of visible) if (id && this.isOnScreen(id)) ui.tabs.clearChanged(id);
  }

  /** True when the user can see this document: it shows in its pane, and a narrow window does not hide the pane. */
  isOnScreen(tabId: string): boolean {
    const doc = this.options.docs.get(tabId);
    if (!doc?.host.classList.contains('is-active')) return false;
    return !this.collapsed || this.view(ui.tabs.focusedPaneId)?.body.contains(doc.host) === true;
  }

  /** The panes whose tab bars lie in the title row. A narrow window has only the active pane. */
  rowPanes(): string[] {
    if (this.collapsed) return [ui.tabs.focusedPaneId];
    return topPanes(ui.tabs.tree()).map((p) => p.id);
  }

  /** Note the scroll places of the strips now. The returned function puts them back after the strips moved in the page. */
  keepStripScroll(): () => void {
    const places = [...this.views.values()].map((v) => [v.strip, v.strip.scrollPlace] as const);
    return () => places.forEach(([strip, place]) => (strip.scrollPlace = place));
  }

  strip(paneId: string): TabStrip | undefined {
    return this.views.get(paneId)?.strip;
  }

  /** The strip of the active pane (F6, the keys of the tabs). */
  get focusedStrip(): TabStrip | undefined {
    return this.strip(ui.tabs.focusedPaneId);
  }

  /** True when the node is in a tab bar of a lower pane. */
  barContains(node: Node | null): boolean {
    return !!node && [...this.views.values()].some((v) => v.bar.contains(node));
  }

  get keyboardActive(): boolean {
    return [...this.views.values()].some((v) => v.strip.keyboardActive);
  }

  /** The body for a new document, until the tree names its tab. */
  get defaultBody(): HTMLElement {
    return this.view(ui.tabs.focusedPaneId)?.body ?? [...this.views.values()][0].body;
  }

  /** The + button of a pane: the new sheet opens in that pane. */
  newSheetButton(paneId: string): HTMLElement {
    return h(
      'button',
      {
        type: 'button',
        class: 'zb-icon-button zb-new',
        'aria-label': t('ui.chrome.new_sheet'),
        title: t('ui.chrome.new_sheet'),
        on: {
          click: () => {
            this.focusPane(paneId);
            void shellCall('new').catch((e) => console.warn('[zettelblock] new failed', e));
          },
        },
      },
      plusIcon(),
    );
  }

  /** The user went to this pane. */
  focusPane(paneId: string) {
    if (paneId === ui.tabs.focusedPaneId || !ui.tabs.focusPane(paneId)) return;
    const showing = ui.tabs.activeTabId;
    if (showing) this.options.onFocusTab(showing);
    this.refresh();
    if (this.collapsed) this.options.onRowChange();
    void shellCall('paneFocus', { paneId }).catch((e: ShellError) => console.warn('[zettelblock] paneFocus failed', e));
  }

  /* The title row. chrome.ts draws one bar for each pane there and tells them here. */

  /** The bars of the title row, by pane. They follow the width of their panes. */
  attachRow(row: HTMLElement, barArea: HTMLElement, bars: Map<string, HTMLElement>) {
    this.rowEl = row;
    this.barArea = barArea;
    this.rowBars = bars;
    row.classList.toggle('is-tiled', bars.size > 1);
    for (const d of this.rowDividerEls) d.el.remove();
    this.rowDividerEls = this.collapsed
      ? []
      : topDividers(ui.tabs.tree()).map((divider) => {
          const el = h('div', {
            class: 'zb-row-divider',
            'aria-hidden': 'true',
            on: {
              pointerdown: (e) => this.startResize(e as PointerEvent, divider.split.id, divider.index),
              dblclick: () => this.resetSizes(divider.split.id),
            },
          });
          row.append(el);
          return { el, divider };
        });
    this.syncRow();
    // The width of the leaf and the window buttons is known now.
    this.applyMinimums(ui.tabs.tree());
    this.updateCollapsed();
  }

  private syncRow() {
    if (!this.rowEl) return;
    const tiled = this.rowBars.size > 1;
    const left = this.rowEl.getBoundingClientRect().left;
    const area = (this.barArea ?? this.rowEl).getBoundingClientRect();
    // Each bar starts where its pane starts (after the leaf for the first one) and reaches the next pane, so
    // it also covers the divider. The last one ends where the cog and the window buttons begin.
    const bars = [...this.rowBars];
    bars.forEach(([id, bar], i) => {
      const view = this.views.get(id);
      if (!tiled || !view) {
        bar.style.width = '';
        return;
      }
      const start = Math.max(view.el.getBoundingClientRect().left, area.left);
      const next = bars[i + 1] && this.views.get(bars[i + 1][0]);
      bar.style.width = `${Math.max(0, (next ? next.el.getBoundingClientRect().left : area.right) - start)}px`;
    });
    // The same x as the divider below: both have a box 7 px wide with the line 3 px in, so the same number gives the same device pixel.
    for (const { el, divider } of this.rowDividerEls) {
      const below = this.splitEls.get(divider.split.id)?.[divider.index]?.previousElementSibling;
      if (below) el.style.left = `${below.getBoundingClientRect().left + 3 - left}px`;
    }
  }

  private onResize() {
    this.updateCollapsed();
    this.syncRow();
    this.options.onLayout();
  }

  /* The narrow window: only the active pane shows. */

  private updateCollapsed() {
    const tree = ui.tabs.tree();
    const { clientWidth: width, clientHeight: height } = this.options.container;
    // The dividers take 1 px each. A window too small for the smallest panes has room for one pane only.
    const panes = panesOf(tree).length;
    const next = panes > 1 && width > 0 && (width < COLLAPSE_BELOW || width < this.minSize(tree, true) + panes - 1 || height < this.minSize(tree, false) + panes - 1);
    if (next === this.collapsed) return;
    this.collapsed = next;
    this.el.classList.toggle('is-collapsed', next);
    this.refresh();
    this.options.onRowChange();
    void shellCall('panesCollapsed', { collapsed: next }).catch(() => undefined);
  }

  /* The dividers. */

  private minSize(node: PaneNode, horizontal: boolean): number {
    if (node.type === 'pane') return horizontal ? MIN_WIDTH + this.reserve(node.id) : MIN_HEIGHT;
    const sizes = node.children.map((child) => this.minSize(child, horizontal));
    return (node.dir === 'row') === horizontal ? sizes.reduce((a, b) => a + b, 0) : Math.max(...sizes);
  }

  /** What the title row takes from this pane: the leaf on the first, the window buttons on the last. */
  private reserve(paneId: string): number {
    const top = topPanes(ui.tabs.tree());
    const r = this.options.rowReserve();
    return (top[0]?.id === paneId ? r.left : 0) + (top[top.length - 1]?.id === paneId ? r.right : 0);
  }

  private findSplit(node: PaneNode, id: string): PaneSplit | null {
    if (node.type === 'pane') return null;
    if (node.id === id) return node;
    for (const child of node.children) {
      const hit = this.findSplit(child, id);
      if (hit) return hit;
    }
    return null;
  }

  private startResize(e: PointerEvent, splitId: string, index: number) {
    const split = this.findSplit(ui.tabs.tree(), splitId);
    const kids = this.splitEls.get(splitId);
    if (e.button !== 0 || !split || !kids) return;
    e.preventDefault();
    const target = e.currentTarget as HTMLElement;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      /* no active pointer */
    }
    const horizontal = split.dir === 'row';
    const sizes = [...split.sizes];
    const pos = (ev: PointerEvent) => (horizontal ? ev.clientX : ev.clientY);
    const length = (el: HTMLElement) => (horizontal ? el.getBoundingClientRect().width : el.getBoundingClientRect().height);
    const a = kids[index - 1];
    const b = kids[index];
    const a0 = sizes[index - 1];
    const b0 = sizes[index];
    const pxA = length(a);
    const pxB = length(b);
    const start = pos(e);
    const perPx = (a0 + b0) / Math.max(1, pxA + pxB);
    const minA = this.minSize(split.children[index - 1], horizontal) * perPx;
    const minB = this.minSize(split.children[index], horizontal) * perPx;
    this.resizingSplit = splitId;
    document.body.classList.add(horizontal ? 'zb-pane-resizing-row' : 'zb-pane-resizing-column');
    const move = (ev: PointerEvent) => {
      const delta = Math.max(minA - a0, Math.min(b0 - minB, (pos(ev) - start) * perPx));
      sizes[index - 1] = a0 + delta;
      sizes[index] = b0 - delta;
      a.style.flex = `${sizes[index - 1]} 1 0`;
      b.style.flex = `${sizes[index]} 1 0`;
    };
    const end = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
      this.resizingSplit = null;
      document.body.classList.remove('zb-pane-resizing-row', 'zb-pane-resizing-column');
      this.sendSizes(splitId, sizes);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  }

  private resetSizes(splitId: string) {
    const split = this.findSplit(ui.tabs.tree(), splitId);
    if (!split) return;
    const sizes = split.children.map(() => 1);
    this.splitEls.get(splitId)?.forEach((kid) => (kid.style.flex = '1 1 0'));
    this.sendSizes(splitId, sizes);
  }

  private sendSizes(splitId: string, sizes: number[]) {
    ui.tabs.setSizes(splitId, sizes);
    void shellCall('paneSizes', { splitId, sizes }).catch((e: ShellError) => console.warn('[zettelblock] paneSizes failed', e));
  }

  /* Moving a tab. */

  /** True when a tab can make a new pane at this side of a pane. `tabId` null: something from outside the window. */
  canEdge(tabId: string | null, paneId: string, side: PaneSide): boolean {
    if (!ui.tabs.hasLayout || this.collapsed || !canSplit(ui.tabs.tree(), tabId, paneId, side)) return false;
    const view = this.views.get(paneId);
    if (!view) return false;
    const r = view.el.getBoundingClientRect();
    if (side === 'left' || side === 'right') return r.width >= 2 * MIN_WIDTH + this.reserve(paneId);
    return r.height >= 2 * MIN_HEIGHT;
  }

  /** The move of the tab menu (a keyboard user reaches the same menu). */
  splitTab(tabId: string, side: PaneSide) {
    const paneId = paneOfTab(ui.tabs.tree(), tabId)?.id;
    if (paneId) this.sendMove(tabId, paneId, side);
  }

  private sendMove(tabId: string, paneId: string, side: PaneSide | null, index?: number) {
    void shellCall('paneMoveTab', { tabId, paneId, side, ...(index !== undefined ? { index } : {}) }).catch((e: ShellError) => console.warn('[zettelblock] paneMoveTab failed', e));
  }

  /**
   * What a drag at this point would do, or null. `tabId` null asks for something from outside the window: no
   * tab leaves a pane then, and a pane joins always.
   */
  dropTargetAt(x: number, y: number, tabId: string | null): DropTarget | null {
    const inside = (r: DOMRect) => x >= r.left && x < r.right && y >= r.top && y < r.bottom;
    const panes = this.collapsed ? [ui.tabs.focusedPaneId] : panesOf(ui.tabs.tree()).map((p) => p.id);
    for (const id of panes) {
      const view = this.views.get(id);
      if (!view) continue;
      const bar = this.barRect(view);
      if (bar && inside(bar)) {
        const tabs = view.strip.tabRects();
        const index = insertIndex(tabs.map((r) => r.left + r.width / 2), x);
        const markX = tabs.length === 0 ? bar.left + 8 : index < tabs.length ? tabs[index].left : tabs[tabs.length - 1].right;
        return { kind: 'bar', paneId: id, index, markX, rect: bar };
      }
    }
    for (const id of panes) {
      const view = this.views.get(id);
      if (!view) continue;
      const r = view.body.getBoundingClientRect();
      if (!inside(r)) continue;
      const fx = (x - r.left) / r.width;
      const fy = (y - r.top) / r.height;
      const nearest = Math.min(fx, 1 - fx, fy, 1 - fy);
      if (nearest > EDGE_ZONE) {
        if (tabId !== null && paneOfTab(ui.tabs.tree(), tabId)?.id === id) return null;
        return { kind: 'join', paneId: id, rect: r };
      }
      const side: PaneSide = nearest === fx ? 'left' : nearest === 1 - fx ? 'right' : nearest === fy ? 'top' : 'bottom';
      if (!this.canEdge(tabId, id, side)) return null;
      const half = side === 'left' || side === 'right' ? new DOMRect(side === 'left' ? r.left : r.left + r.width / 2, r.top, r.width / 2, r.height) : new DOMRect(r.left, side === 'top' ? r.top : r.top + r.height / 2, r.width, r.height / 2);
      return { kind: 'split', paneId: id, side, rect: half };
    }
    return null;
  }

  private barRect(view: PaneView): DOMRect | null {
    if (!view.bar.hidden) return view.bar.getBoundingClientRect();
    const bar = this.rowBars.get(view.id);
    if (!bar) return null;
    // With one pane the bar has no box of its own (chrome.css): the row is the bar.
    return this.rowBars.size > 1 || !this.rowEl ? bar.getBoundingClientRect() : this.rowEl.getBoundingClientRect();
  }

  /** A tab drag starts. `cancel` lets the strip forget its press when Esc ends the drag. */
  startDrag(tabId: string, cancel: () => void) {
    this.dragTab = tabId;
    this.cancelStrip = cancel;
    this.ghost.textContent = ui.tabs.get(tabId)?.title ?? '';
    document.body.classList.add('zb-tab-dragging');
    window.addEventListener('keydown', this.onDragKey, true);
  }

  moveDrag(x: number, y: number) {
    if (!this.dragTab) return;
    this.ghost.hidden = false;
    this.ghost.style.transform = `translate(${x + 12}px, ${y + 10}px)`;
    this.dropTarget = this.dropTargetAt(x, y, this.dragTab);
    this.showTarget(this.dropTarget);
  }

  /** A file dragged in from outside (fileDrag `over`): the same zones and the same highlight as a tab. */
  fileDragOver(x: number, y: number) {
    this.showTarget(this.dropTargetAt(x, y, null));
  }

  /** The file drag left the window or stopped. */
  fileDragEnd() {
    this.showTarget(null);
  }

  /** The place of a file drop (fileDrag `drop`). No point, or no zone there: the Shell opens the files in the focused pane. */
  fileDropPlace(x: number | undefined, y: number | undefined): { paneId: string | null; side: PaneSide | null; index?: number } {
    const target = x === undefined || y === undefined ? null : this.dropTargetAt(x, y, null);
    this.showTarget(null);
    if (!target) return { paneId: null, side: null };
    if (target.kind === 'split') return { paneId: target.paneId, side: target.side };
    return { paneId: target.paneId, side: null, ...(target.kind === 'bar' ? { index: target.index } : {}) };
  }

  /**
   * Show a drop target. The highlight appears at its final size and place, and only its opacity changes
   * For another zone, the old one fades
   * out where it is and a new one fades in. The same highlight serves tabs and files.
   */
  private showTarget(target: DropTarget | null) {
    const markOn = target?.kind === 'bar';
    if (target?.kind === 'bar') Object.assign(this.mark.style, { left: `${target.markX - 1}px`, top: `${target.rect.top + 6}px`, height: `${target.rect.height - 8}px` });
    this.mark.classList.toggle('is-on', markOn);
    const rect = target && target.kind !== 'bar' ? target.rect : null;
    const same = rect && this.zoneRect && rect.left === this.zoneRect.left && rect.top === this.zoneRect.top && rect.width === this.zoneRect.width && rect.height === this.zoneRect.height;
    if (same) return;
    if (this.zone) {
      const old = this.zone;
      old.classList.remove('is-on');
      setTimeout(() => old.remove(), ZONE_FADE_MS);
    }
    this.zone = null;
    this.zoneRect = rect;
    if (!rect) return;
    const zone = h('div', { class: 'zb-drop-zone', style: `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px` });
    document.body.append(zone);
    // The start of the fade needs one layout with no opacity.
    void zone.offsetWidth;
    zone.classList.add('is-on');
    this.zone = zone;
  }

  private clearDrag() {
    this.dragTab = null;
    this.dropTarget = null;
    this.cancelStrip = null;
    this.showTarget(null);
    this.ghost.hidden = true;
    document.body.classList.remove('zb-tab-dragging');
    window.removeEventListener('keydown', this.onDragKey, true);
  }

  /** Esc, or the system took the pointer. Nothing moved. */
  cancelDrag() {
    const cancel = this.cancelStrip;
    this.clearDrag();
    cancel?.();
  }

  /** The pointer is up: do the move. Returns false when nothing was done, so the tab stays. */
  endDrag(): boolean {
    const tabId = this.dragTab;
    const target = this.dropTarget;
    this.clearDrag();
    if (!tabId || !target) return false;
    if (target.kind === 'split') {
      this.sendMove(tabId, target.paneId, target.side);
      return true;
    }
    const index = target.kind === 'bar' ? target.index : undefined;
    // A Shell with no tree has one pane and takes the order only.
    if (!ui.tabs.hasLayout) {
      if (index !== undefined) {
        const from = ui.tabs.list().findIndex((tab) => tab.tabId === tabId);
        ui.tabs.move(tabId, index > from ? index - 1 : index);
      }
      // Not activateTab: after a move the bars draw again and the order goes to the Shell even when the tab was active.
      ui.tabs.activate(tabId);
      this.refresh();
      void reportTabOrder();
      return true;
    }
    this.sendMove(tabId, target.paneId, null, index);
    return true;
  }
}
