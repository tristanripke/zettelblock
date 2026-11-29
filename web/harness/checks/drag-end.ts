// The dragEndCheck group of the test page: npm run harness -- --only dragEndCheck.
import { EditorView } from '@codemirror/view';
import { panesOf } from '../../src/panes';
import { shellCall, ui } from '../../src/ui/store';
import { TAURI } from '../env';
import { closeDoc, openDoc, resetFakePanes, settle, showDoc } from '../shell/tabs';

/**
 * Nothing outlives its owner (12.1, 19.2): a table that goes away during a drag (a column resize, a row move, a
 * cell selection) takes its document listeners and its body class with it, and a pane that closes stops the
 * observer of its tab strip.
 */
export async function dragEndCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  // Count the document listeners of a drag while this check runs.
  const live = new Set<unknown>();
  const add = document.addEventListener;
  const remove = document.removeEventListener;
  document.addEventListener = function (this: Document, type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | AddEventListenerOptions) {
    if (type === 'mousemove' || type === 'mouseup' || type === 'keydown') live.add(fn);
    return add.call(this, type, fn as EventListenerOrEventListenerObject, opts);
  } as typeof document.addEventListener;
  document.removeEventListener = function (this: Document, type: string, fn: EventListenerOrEventListenerObject | null, opts?: boolean | EventListenerOptions) {
    live.delete(fn);
    return remove.call(this, type, fn as EventListenerOrEventListenerObject, opts);
  } as typeof document.removeEventListener;
  const text = '# Drag\n\n| Name | Value | Note |\n| --- | --- | --- |\n| one | 1 | a note |\n| two | 2 | another note |\n\nAfter the table.\n';
  const mouse = (target: EventTarget, type: string, x: number, y: number, buttons = 1) =>
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons }));
  /** The tab shows the text, and its table is drawn with its gutter. */
  const tableShows = () => {
    const view = zb.active()?.view;
    const widget = view?.dom.querySelector('.cm-table-widget');
    return view?.state.doc.toString() === text && !!widget?.querySelector('.cm-table-gutter') && !!widget.querySelector('[data-row="2"][data-col="2"]');
  };
  const viewGone = (id: string) => !document.querySelector(`.zb-view[data-doc-id="${id}"]`);
  const shown = (widget: HTMLElement, cls: string) => !!widget.querySelector(`${cls}.is-visible`);
  try {
    for (const kind of ['column resize', 'row move', 'cell selection'] as const) {
      const id = `drag-end-${kind.replace(' ', '-')}`;
      openDoc(id, text, `C:\\Drag\\${id}.md`);
      showDoc(id);
      await settle(tableShows);
      const view = zb.active()!.view;
      const widget = view.dom.querySelector<HTMLElement>('.cm-table-widget');
      const gutter = widget?.querySelector<HTMLElement>('.cm-table-gutter');
      const cell = widget?.querySelector<HTMLElement>('[data-row="1"][data-col="1"]');
      if (!widget || !gutter || !cell) {
        check(false, `${kind}: the table shows`);
        closeDoc(id);
        continue;
      }
      const before = live.size;
      if (kind === 'column resize') {
        const th = widget.querySelector<HTMLElement>('th')!.getBoundingClientRect();
        mouse(gutter, 'mousemove', th.right - 1, th.top + 8, 0);
        await settle(() => shown(widget, '.cm-table-resize-col'));
        const zone = widget.querySelector<HTMLElement>('.cm-table-resize-col')!;
        mouse(zone, 'mousedown', th.right - 1, th.top + 8);
        mouse(document, 'mousemove', th.right + 30, th.top + 8);
      } else if (kind === 'row move') {
        const r = cell.getBoundingClientRect();
        mouse(gutter, 'mousemove', r.left + 4, r.top + r.height / 2, 0);
        await settle(() => shown(widget, '.cm-table-row-handle'));
        const handle = widget.querySelector<HTMLElement>('.cm-table-row-handle')!.getBoundingClientRect();
        mouse(widget.querySelector('.cm-table-row-handle')!, 'mousedown', handle.left + handle.width / 2, handle.top + handle.height / 2);
        mouse(document, 'mousemove', handle.left + handle.width / 2, handle.top + 40);
      } else {
        const r = cell.getBoundingClientRect();
        mouse(cell, 'mousedown', r.left + 6, r.top + r.height / 2);
      }
      // The drag has started and holds its document listeners.
      await settle(() => live.size > before);
      const during = live.size - before;
      closeDoc(id);
      await settle(() => viewGone(id));
      const after = live.size - before;
      const bodyClass = document.body.classList.contains('zb-table-resizing');
      check(during > 0 && after === 0 && !bodyClass, `${kind}: a table that closes during the drag removes its listeners (${during} during the drag, ${after} after)${bodyClass ? ', but the resize class stays on the body' : ''}`);
      // A late mouseup must find nothing to do.
      mouse(document, 'mouseup', 0, 0, 0);
    }
  } finally {
    document.addEventListener = add;
    document.removeEventListener = remove;
  }

  // A drag that ends from outside (here a second press) ends as cancelled: a resize gives back the old width, and a
  // move puts its block back with nothing dimmed.
  openDoc('drag-end-cancel', text, 'C:\\Drag\\cancel.md');
  showDoc('drag-end-cancel');
  await settle(tableShows);
  {
    const view = zb.active()!.view;
    const widget = view.dom.querySelector<HTMLElement>('.cm-table-widget')!;
    const gutter = widget.querySelector<HTMLElement>('.cm-table-gutter')!;
    const th = () => widget.querySelector<HTMLElement>('th')!.getBoundingClientRect();
    const width0 = Math.round(th().width);
    const t0 = th();
    mouse(gutter, 'mousemove', t0.right - 1, t0.top + 8, 0);
    await settle(() => shown(widget, '.cm-table-resize-col'));
    mouse(widget.querySelector('.cm-table-resize-col')!, 'mousedown', t0.right - 1, t0.top + 8);
    mouse(document, 'mousemove', t0.right + 40, t0.top + 8);
    await settle();
    const widthDuring = Math.round(th().width);
    const cell = () => widget.querySelector<HTMLElement>('[data-row="2"][data-col="2"]')!;
    const c = cell().getBoundingClientRect();
    mouse(cell(), 'mousedown', c.left + 6, c.top + c.height / 2);
    await settle();
    mouse(document, 'mouseup', c.left + 6, c.top + c.height / 2, 0);
    await settle();
    const widthAfter = Math.round(th().width);
    check(widthDuring > width0 + 20 && Math.abs(widthAfter - width0) <= 1 && !document.body.classList.contains('zb-table-resizing'), `a resize that a second press ends gives back the old width (${width0} -> ${widthDuring} -> ${widthAfter} px)`);

    const r = widget.querySelector<HTMLElement>('[data-row="1"][data-col="0"]')!.getBoundingClientRect();
    mouse(gutter, 'mousemove', r.left + 4, r.top + r.height / 2, 0);
    await settle(() => shown(widget, '.cm-table-row-handle'));
    const handle = widget.querySelector<HTMLElement>('.cm-table-row-handle')!;
    const hb = handle.getBoundingClientRect();
    mouse(handle, 'mousedown', hb.left + hb.width / 2, hb.top + hb.height / 2);
    mouse(document, 'mousemove', hb.left + hb.width / 2, hb.top + 40);
    // The row is lifted: its ghost follows the pointer.
    await settle(() => !!widget.querySelector('.cm-table-ghost'));
    const lifted = !!widget.querySelector('.cm-table-ghost') && !!widget.querySelector('.is-moving');
    const textBefore = view.state.doc.toString();
    const c2 = cell().getBoundingClientRect();
    mouse(cell(), 'mousedown', c2.left + 6, c2.top + c2.height / 2);
    await settle();
    mouse(document, 'mouseup', c2.left + 6, c2.top + c2.height / 2, 0);
    await settle();
    check(
      lifted && !widget.querySelector('.cm-table-ghost') && !widget.querySelector('.is-moving') && view.state.doc.toString() === textBefore,
      'a row move that a second press ends puts the row back, with nothing dimmed and the text unchanged',
    );
  }
  closeDoc('drag-end-cancel');
  await settle(() => viewGone('drag-end-cancel'));

  // A pane that closes stops the observer of its tab strip.
  if (TAURI) {
    const proto = ResizeObserver.prototype;
    const observe = proto.observe;
    const disconnect = proto.disconnect;
    const watched = new Map<ResizeObserver, Element[]>();
    const stopped = new Set<ResizeObserver>();
    proto.observe = function (this: ResizeObserver, target: Element, options?: ResizeObserverOptions) {
      watched.set(this, [...(watched.get(this) ?? []), target]);
      return observe.call(this, target, options);
    };
    proto.disconnect = function (this: ResizeObserver) {
      stopped.add(this);
      return disconnect.call(this);
    };
    try {
      resetFakePanes();
      openDoc('drag-end-left', '# Left\n', 'C:\\Drag\\left.md');
      openDoc('drag-end-right', '# Right\n', 'C:\\Drag\\right.md');
      showDoc('drag-end-right');
      await settle(() => !!document.querySelector('.zb-view.is-active[data-doc-id="drag-end-right"]'));
      await shellCall('paneMoveTab', { tabId: 'drag-end-right', paneId: panesOf(ui.tabs.tree())[0].id, side: 'right' });
      await settle(() => panesOf(ui.tabs.tree()).length === 2);
      const two = panesOf(ui.tabs.tree()).length;
      const first = panesOf(ui.tabs.tree())[0].id;
      await shellCall('paneMoveTab', { tabId: 'drag-end-right', paneId: first, side: null });
      await settle(() => panesOf(ui.tabs.tree()).length === 1);
      const one = panesOf(ui.tabs.tree()).length;
      const strips = [...watched].filter(([, targets]) => targets.some((t) => t.classList.contains('zb-tabs')));
      const gone = strips.filter(([, targets]) => targets.every((t) => !t.isConnected));
      check(two === 2 && one === 1 && gone.length >= 1 && gone.every(([ro]) => stopped.has(ro)), `a pane that closes stops the observer of its tab strip (${gone.filter(([ro]) => stopped.has(ro)).length} of ${gone.length} stopped, panes ${two} then ${one})`);
    } finally {
      proto.observe = observe;
      proto.disconnect = disconnect;
      resetFakePanes();
      closeDoc('drag-end-left');
      closeDoc('drag-end-right');
    }
  }
  showDoc('sample');
  await settle(() => !!document.querySelector('.zb-view.is-active[data-doc-id="sample"]'));
  return out;
}
