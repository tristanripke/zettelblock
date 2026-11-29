// The link popup (ARCHITECTURE.md 5.2). It opens near the text. Ctrl+K, the toolbar's link button, or the Format menu opens it next to the selection. On an
// existing link it shows the URL with Open, Edit and Remove. Otherwise it asks for the text and the URL.
// Enter applies, and Esc cancels. Both give the focus back to the text. One change, one Ctrl+Z.
import type { EditorView } from '@codemirror/view';
import { linkAt, removeLink, setLink, type LinkAt } from '../format';
import { openLink } from '../md/links';
import { classifyLink } from '../paths';
import { h } from '../widgets/dom';
import './popover.css';
import { t } from '../i18n';

export class LinkPopup {
  private root: HTMLElement | null = null;
  private view: EditorView | null = null;
  private readonly onDown = (e: Event) => {
    if (this.root && !this.root.contains(e.target as Node)) this.close(false);
  };

  get isOpen(): boolean {
    return this.root !== null;
  }

  /**
   * Open the popup for the selection of `view`: the link there, or a new link. With `edit`, a link
   * opens in its edit form at once (Edit link in the editor menu, 19.6).
   */
  open(view: EditorView, edit = false) {
    this.close(false);
    this.view = view;
    const at = linkAt(view.state);
    if (at && !edit) this.showLink(at);
    else this.showEdit(at);
  }

  /** Close it. With `refocus`, the focus goes back to the text. */
  close(refocus: boolean) {
    if (!this.root) return;
    this.root.remove();
    this.root = null;
    document.removeEventListener('pointerdown', this.onDown, true);
    if (refocus) this.view?.focus();
  }

  /** An existing link: the URL with Open, Edit and Remove. */
  private showLink(at: LinkAt) {
    const view = this.view!;
    const button = (label: string, fk: string, run: () => void) =>
      h('button', { type: 'button', class: 'zb-pop-button', 'data-fk': fk, on: { click: run } }, label);
    this.mount(
      h(
        'div',
        { class: 'zb-pop-row' },
        h('span', { class: 'zb-pop-url', title: at.url }, at.url),
        button(t('ui.linkpopup.open'), 'link:open', () => {
          const c = classifyLink(at.url);
          this.close(true);
          openLink(view, c.kind, c.target);
        }),
        button(t('ui.linkpopup.edit'), 'link:edit', () => this.showEdit(at)),
        button(t('ui.linkpopup.remove'), 'link:remove', () => {
          view.dispatch(removeLink(view.state, at));
          this.close(true);
        }),
      ),
      'link:open',
    );
  }

  /** A new link, or the edit of `at`: the text and the URL. */
  private showEdit(at: LinkAt | null) {
    const view = this.view!;
    const sel = view.state.selection.main;
    const text = h('input', { type: 'text', class: 'zb-pop-input', 'data-fk': 'link:text', value: at ? at.text : view.state.sliceDoc(sel.from, sel.to), 'aria-label': t('ui.linkpopup.link_text') });
    const url = h('input', { type: 'text', class: 'zb-pop-input', 'data-fk': 'link:url', value: at ? at.url : '', placeholder: t('ui.linkpopup.url_placeholder'), 'aria-label': t('ui.linkpopup.link_address') });
    const apply = () => {
      if (url.value.trim() === '') {
        url.focus();
        return;
      }
      view.dispatch(setLink(view.state, text.value, url.value, at));
      this.close(true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        apply();
      }
    };
    text.addEventListener('keydown', onKey);
    url.addEventListener('keydown', onKey);
    this.mount(
      h(
        'div',
        { class: 'zb-pop-form' },
        h('label', { class: 'zb-pop-label' }, t('ui.linkpopup.text'), text),
        h('label', { class: 'zb-pop-label' }, t('ui.linkpopup.address'), url),
        h(
          'div',
          { class: 'zb-pop-actions' },
          h('button', { type: 'button', class: 'zb-pop-button', 'data-fk': 'link:cancel', on: { click: () => this.close(true) } }, t('ui.linkpopup.cancel')),
          h('button', { type: 'button', class: 'zb-pop-button primary', 'data-fk': 'link:apply', on: { click: apply } }, t('ui.linkpopup.apply')),
        ),
      ),
      'link:url',
    );
  }

  /** Put the content in the popup near the selection, and focus `focusFk`. */
  private mount(content: HTMLElement, focusFk: string) {
    const view = this.view!;
    if (!this.root) {
      this.root = h('div', { class: 'zb-pop zb-linkpop', role: 'dialog', 'aria-label': t('ui.linkpopup.link') });
      this.root.addEventListener('keydown', (e) => this.onKey(e));
      document.body.appendChild(this.root);
      document.addEventListener('pointerdown', this.onDown, true);
    }
    this.root.replaceChildren(content);
    placeNear(this.root, view);
    this.root.querySelector<HTMLElement>(`[data-fk="${focusFk}"]`)?.focus();
  }

  /** Esc closes the popup, and Tab stays inside it. */
  private onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close(true);
      return;
    }
    if (e.key !== 'Tab' || !this.root) return;
    const items = [...this.root.querySelectorAll<HTMLElement>('button, input')];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = (i + (e.shiftKey ? items.length - 1 : 1)) % items.length;
    e.preventDefault();
    items[next]?.focus();
  }
}

/**
 * Place a popup under the selection of `view`, or above it when there is no room below, and keep it
 * inside the window.
 */
export function placeNear(el: HTMLElement, view: EditorView, gap = 6) {
  const box = selectionBox(view);
  if (box) placeAt(el, box, gap, 'below');
}

/** The screen box of the selection start (`a`) and end (`b`). A layout read: not during an editor update. */
export interface SelectionBox {
  a: { left: number; top: number; bottom: number };
  b: { left: number; top: number; bottom: number };
  /** The top of the editor area: a popup above the text stays below it (not on the tab strip). */
  areaTop: number;
}

/** Read the screen box of the main selection, or null when it is out of view. */
export function selectionBox(view: EditorView): SelectionBox | null {
  const sel = view.state.selection.main;
  const a = view.coordsAtPos(sel.from) ?? view.coordsAtPos(sel.head);
  const b = view.coordsAtPos(sel.to) ?? a;
  return a && b ? { a, b, areaTop: view.scrollDOM.getBoundingClientRect().top } : null;
}

/**
 * Place a popup next to a selection box: on the side `prefer` when there is room, else on the
 * other side. It stays inside the window. It reads only the size of the popup.
 */
export function placeAt(el: HTMLElement, { a, b, areaTop }: SelectionBox, gap: number, prefer: 'below' | 'above') {
  const r = el.getBoundingClientRect();
  const below = b.bottom + gap;
  const above = Math.min(a.top, b.top) - gap - r.height;
  const fitsBelow = below + r.height <= window.innerHeight - 4;
  const fitsAbove = above >= Math.max(4, areaTop);
  const side = prefer === 'above' ? (fitsAbove || !fitsBelow ? 'above' : 'below') : fitsBelow || !fitsAbove ? 'below' : 'above';
  const top = side === 'below' ? below : above;
  const left = Math.max(4, Math.min(a.left, window.innerWidth - r.width - 4));
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(Math.max(4, Math.min(top, window.innerHeight - r.height - 4)))}px`;
  el.dataset.side = side;
}
