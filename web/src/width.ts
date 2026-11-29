// Adjustable width of the text column (ARCHITECTURE.md section 5).
// The column is centered. An invisible handle runs along each edge. A drag
// moves both edges by the same amount. Nothing shows until the pointer hovers
// a handle. Each handle sits 48 px outside its column edge, clear of the
// row handles of tables (16 px strip left of the column).
// A width change keeps each visible view on the words at its top (keepPlace), and a
// drag re-wraps only the visible views: hidden tabs follow once, when it ends.
import { EditorSelection, type StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { post } from './bridge';
import { contentZoom } from './zoom';

export const DEFAULT_WIDTH = 750;
const MIN_WIDTH = 400;
const STEP = 50;
// At least 56 px stay between the window edge and the text column on both
// sides, also at full width (ARCHITECTURE.md 11.4).
export const SIDE_PADDING = 56;
const HANDLE = 8;
/**
 * The distance from a column edge to the center of its handle. The handle
 * sits in the side margin, so its line does not touch the text or a table.
 */
export const HANDLE_GAP = 48;

export interface WidthHost {
  container: HTMLElement;
  views(): EditorView[];
  active(): EditorView | null;
}

/** The tab element of a view, when it shows (the active tab of a pane). */
function shownHost(view: EditorView): HTMLElement | null {
  return view.dom.closest<HTMLElement>('.zb-view.is-active');
}

/** The text position and the layout node at a point, from the browser's own hit test. */
function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  const doc = document as Document & { caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null };
  if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(x, y);
    return range ? { node: range.startContainer, offset: range.startOffset } : null;
  }
  const caret = doc.caretPositionFromPoint?.(x, y);
  return caret ? { node: caret.offsetNode, offset: caret.offset } : null;
}

/**
 * How one view keeps its place across a width change. A shown view holds the character at the top left of its
 * text at the same height on screen, so a long paragraph that re-wraps does not slide under the reader. The
 * height comes from the layout, because CodeMirror's own coordinates of a row inside a long wrapped line can be
 * a row off while it re-wraps. The anchor is the character itself, not the gap before it: at the start of a
 * wrapped row that gap also ends the row above. When the top of the view is not a text line (a table, an
 * image, a rendered block), or the view is hidden, it keeps its top line block, as the scroll snapshot does.
 */
function keepPlace(view: EditorView): StateEffect<unknown> {
  const snapshot = view.scrollSnapshot();
  if (!shownHost(view)) return snapshot;
  const top = view.scrollDOM.getBoundingClientRect().top;
  const left = view.contentDOM.getBoundingClientRect().left;
  const hit = caretAt(left + 3, top + 3);
  const { node, offset } = hit ?? {};
  if (!(node instanceof Text) || offset === undefined || offset >= node.length || !node.parentElement?.closest('.cm-line') || !view.contentDOM.contains(node)) {
    return snapshot;
  }
  const range = document.createRange();
  range.setStart(node, offset);
  range.setEnd(node, offset + 1);
  const row = range.getClientRects()[0];
  if (!row) return snapshot;
  let pos: number;
  try {
    pos = view.posAtDOM(node, offset);
  } catch {
    return snapshot;
  }
  return EditorView.scrollIntoView(EditorSelection.cursor(pos, 1), { y: 'start', yMargin: row.top - top });
}

export class ContentWidth {
  /**
   * The width in px at 100 % zoom, or null for full width. The content zoom (zoom.ts) scales the
   * column on screen, so a line keeps the same number of characters at every zoom.
   */
  width: number | null = DEFAULT_WIDTH;
  private lastFixed = DEFAULT_WIDTH;
  private left: HTMLElement;
  private right: HTMLElement;
  private dragging = false;

  constructor(private host: WidthHost) {
    this.left = this.makeHandle('left');
    this.right = this.makeHandle('right');
    this.applyCss();
    new ResizeObserver(() => this.position()).observe(host.container);
  }

  private makeHandle(side: 'left' | 'right'): HTMLElement {
    const el = document.createElement('div');
    el.className = `zb-width-handle zb-width-handle-${side}`;
    el.setAttribute('aria-hidden', 'true');
    this.host.container.appendChild(el);
    el.addEventListener('pointerdown', (e) => this.startDrag(e, el, side));
    el.addEventListener('dblclick', (e) => {
      e.preventDefault();
      this.set(DEFAULT_WIDTH, true);
    });
    // The handles sit over the editor margin. Let the wheel still scroll the text.
    el.addEventListener(
      'wheel',
      (e) => {
        // Ctrl+wheel is zoom (main.ts), not scroll.
        if (e.ctrlKey) return;
        const view = this.host.active();
        if (view) view.scrollDOM.scrollBy({ top: e.deltaY, left: e.deltaX });
      },
      { passive: true },
    );
    return el;
  }

  /** The widest column that fits the window, in px at 100 % zoom. */
  private available(): number {
    const view = this.host.active() ?? this.host.views()[0];
    const width = view ? view.scrollDOM.clientWidth : this.host.container.clientWidth;
    return Math.max(MIN_WIDTH, (width - 2 * SIDE_PADDING) / contentZoom());
  }

  /**
   * Set the column width in CSS. At rest it sits on the root element (a page around the editor may override it
   * there). During a drag it goes only on the shown tabs, so the hidden ones do not re-wrap at every step and the
   * rest of the page is not restyled. The end of the drag puts it back on the root, once.
   */
  private applyCss(shownOnly = false) {
    const value =
      this.width === null
        ? `calc(100% - 2 * min(${SIDE_PADDING}px, 10%))`
        : `min(calc(${this.width}px * var(--zb-zoom, 1)), calc(100% - 2 * min(${SIDE_PADDING}px, 10%)))`;
    const hosts = this.host.views().map((v) => v.dom.closest<HTMLElement>('.zb-view'));
    if (shownOnly) {
      for (const host of hosts) if (host?.classList.contains('is-active')) host.style.setProperty('--zb-column', value);
      return;
    }
    for (const host of hosts) host?.style.removeProperty('--zb-column');
    document.documentElement.style.setProperty('--zb-column', value);
  }

  /** Change the width in CSS and keep each view in place (keepPlace, taken before the change). */
  private reflow(views: EditorView[], places: StateEffect<unknown>[], shownOnly: boolean) {
    this.applyCss(shownOnly);
    views.forEach((v, i) => {
      if (!shownOnly || shownHost(v)) v.dispatch({ effects: places[i] });
    });
    this.position();
  }

  /** Change the width and keep each view on the same content (keepPlace). */
  set(width: number | null, notify: boolean) {
    if (width !== null) width = Math.max(MIN_WIDTH, Math.round(width));
    if (width === this.width) return;
    const views = this.host.views();
    const places = views.map(keepPlace);
    this.width = width;
    if (width !== null) this.lastFixed = width;
    this.reflow(views, places, false);
    if (notify) post({ type: 'contentWidth', width });
  }

  /** Put the handles HANDLE_GAP px outside the edges of the active column. */
  position() {
    const view = this.host.active();
    if (!view) {
      this.left.style.display = this.right.style.display = 'none';
      return;
    }
    const box = this.host.container.getBoundingClientRect();
    const content = view.contentDOM.getBoundingClientRect();
    // The handles belong to the pane of the active view. In a small pane they have no room.
    const pane = (view.dom.closest('.zb-pane-body') ?? this.host.container).getBoundingClientRect();
    const leftX = content.left - HANDLE_GAP - HANDLE / 2;
    const rightX = content.right + HANDLE_GAP - HANDLE / 2;
    for (const [el, x] of [
      [this.left, leftX],
      [this.right, rightX],
    ] as const) {
      el.style.display = x >= pane.left && x + HANDLE <= pane.right ? '' : 'none';
      el.style.left = `${x - box.left}px`;
      el.style.top = `${pane.top - box.top}px`;
      el.style.height = `${pane.height}px`;
    }
  }

  private startDrag(e: PointerEvent, el: HTMLElement, side: 'left' | 'right') {
    if (e.button !== 0) return;
    const view = this.host.active();
    if (!view) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    // The places from before the drag: each step re-wraps from them, so they do not drift step by step.
    const views = this.host.views();
    const places = views.map(keepPlace);
    const rect = view.contentDOM.getBoundingClientRect();
    const center = (rect.left + rect.right) / 2;
    // Keep the grab point under the pointer: the offset between the pointer and the edge stays the same.
    // Left: the edge is at pointer + grab. Right: the edge is at pointer - grab. (The handles sit
    // HANDLE_GAP px outside the edges, so a wrong sign here moves the column by 2 * HANDLE_GAP.)
    const grab = side === 'left' ? rect.left - e.clientX : e.clientX - rect.right;
    const before = this.width;
    this.dragging = true;
    document.body.classList.add('zb-resizing');
    el.classList.add('is-dragging');

    const move = (ev: PointerEvent) => {
      const half = side === 'left' ? center - (ev.clientX + grab) : ev.clientX - grab - center;
      // The pointer moves in screen px, and the width is in px at 100 % zoom.
      const wanted = (2 * half) / contentZoom();
      const width = wanted >= this.available() ? null : Math.max(MIN_WIDTH, Math.round(wanted));
      if (width === this.width) return;
      this.width = width;
      if (width !== null) this.lastFixed = width;
      this.reflow(views, places, true);
    };
    const end = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      this.dragging = false;
      document.body.classList.remove('zb-resizing');
      el.classList.remove('is-dragging');
      // The hidden tabs take the width now, once. The shown ones have it already and do not move.
      if (this.width !== before) this.reflow(views, places, false);
      else this.position();
      if (this.width !== before) post({ type: 'contentWidth', width: this.width });
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  get isDragging() {
    return this.dragging;
  }

  /**
   * The keyboard actions (widthNarrower, widthWider, widthFull in
   * ARCHITECTURE.md 13). main.ts binds them to the chords from the keymap.
   * The steps start from the width that shows, so each key press changes the
   * column also when the window is narrower than the set width.
   */
  runAction(action: 'widthNarrower' | 'widthWider' | 'widthFull') {
    const avail = this.available();
    const current = Math.min(this.width ?? avail, avail);
    if (action === 'widthFull') {
      this.set(this.width === null ? this.lastFixed : null, true);
    } else if (action === 'widthNarrower') {
      this.set(Math.max(MIN_WIDTH, (Math.ceil(current / STEP) - 1) * STEP), true);
    } else if (this.width !== null) {
      const next = (Math.floor(current / STEP) + 1) * STEP;
      this.set(next >= avail ? null : next, true);
    }
  }
}
