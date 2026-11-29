// Find, and Find and replace (ARCHITECTURE.md 13.1). The find panel is a card at the top of
// the text column with the labels "Find" and "Replace", Find above Replace, both
// fields the same width, the options as word chips, and Replace as a swap icon.
// Ctrl+F opens Find, Ctrl+H Find and replace (Cmd+F and Cmd+Option+F on macOS).
// The same chord again closes the card, and the other one switches the mode. Esc
// closes the card and gives the focus back to the text. The panel sits on the
// CodeMirror search state, so the highlight, F3, and the table search stay.
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
  searchPanelOpen,
  setSearchQuery,
} from '@codemirror/search';
import type { Extension } from '@codemirror/state';
import type { EditorView, Panel, ViewUpdate } from '@codemirror/view';
import { macKeys } from './keys';
import { t } from './i18n';

type IconName = 'search' | 'up' | 'down' | 'close' | 'swap';

/** Line icons on a 16 x 16 box, in the style of the chrome icons. */
const PATHS: Record<IconName, string[]> = {
  search: ['M10.2 10.2 13.5 13.5'],
  up: ['M4 10l4-4 4 4'],
  down: ['M4 6l4 4 4-4'],
  close: ['M4.5 4.5l7 7M11.5 4.5l-7 7'],
  // Two arrows in opposite directions.
  swap: ['M5.5 2.5 3 5l2.5 2.5', 'M3 5h10', 'M10.5 8.5 13 11l-2.5 2.5', 'M13 11H3'],
};

function icon(name: IconName): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  if (name === 'search') {
    const c = document.createElementNS(ns, 'circle');
    c.setAttribute('cx', '7');
    c.setAttribute('cy', '7');
    c.setAttribute('r', '4.2');
    svg.appendChild(c);
  }
  for (const d of PATHS[name]) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** "2 of 12", "No results", "Bad pattern", or nothing for an empty field. */
export function matchCount(view: EditorView): string {
  const query = getSearchQuery(view.state);
  if (!query.search) return '';
  if (!query.valid) return t('editor.search.bad_pattern');
  const sel = view.state.selection.main;
  let total = 0;
  let current = 0;
  const cursor = query.getCursor(view.state);
  for (let r = cursor.next(); !r.done; r = cursor.next()) {
    total++;
    if (r.value.from === sel.from && r.value.to === sel.to) current = total;
    if (total >= 9999) break;
  }
  if (total === 0) return t('editor.search.no_results');
  return current ? t('editor.search.x_of_y', { current, total }) : t('editor.search.x_found', { total });
}

const wantReplace = new WeakMap<EditorView, boolean>();
const panels = new WeakMap<EditorView, FindPanel>();
type Toggle = 'caseSensitive' | 'wholeWord' | 'regexp';

class FindPanel implements Panel {
  readonly dom: HTMLElement;
  readonly top = true;
  replaceMode = false;
  private readonly find: HTMLInputElement;
  private readonly replace: HTMLInputElement;
  private readonly count: HTMLElement;
  private readonly replaceRow: HTMLElement;
  private readonly toggles: Record<Toggle, HTMLButtonElement>;

  constructor(private readonly view: EditorView) {
    const q = getSearchQuery(view.state);
    const mod = macKeys() ? 'Cmd' : 'Ctrl';
    this.find = el('input', 'zb-find-field');
    this.find.value = q.search;
    this.find.setAttribute('aria-label', t('editor.search.find'));
    this.find.spellcheck = false;
    this.replace = el('input', 'zb-find-field');
    this.replace.value = q.replace;
    this.replace.setAttribute('aria-label', t('editor.search.replace'));
    this.replace.spellcheck = false;
    this.count = el('span', 'zb-find-count');
    this.count.setAttribute('aria-live', 'polite');

    const button = (cls: string, tip: string, content: (Node | string)[], run: () => void) => {
      const b = el('button', cls);
      b.type = 'button';
      b.title = tip;
      b.setAttribute('aria-label', tip);
      b.append(...content);
      // The focus stays in the field, so typing goes on after a click.
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', run);
      return b;
    };
    const toggle = (key: Toggle, text: string, tip: string) => {
      const b = button(`zb-find-chip zb-find-toggle zb-find-${key}`, tip, [text], () => {
        b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
        this.commit();
      });
      b.setAttribute('aria-pressed', String(q[key]));
      return b;
    };
    this.toggles = {
      caseSensitive: toggle('caseSensitive', t('editor.search.match_case'), t('editor.search.match_case')),
      wholeWord: toggle('wholeWord', t('editor.search.whole_word'), t('editor.search.whole_word')),
      regexp: toggle('regexp', t('editor.search.regular_expression'), t('editor.search.regular_expression')),
    };
    const prev = button('zb-find-ib', t('editor.search.previous_shift_enter'), [icon('up')], () => this.step(false));
    const next = button('zb-find-ib', t('editor.search.next_enter'), [icon('down')], () => this.step(true));
    const close = button('zb-find-ib', t('editor.search.close_esc'), [icon('close')], () => this.close());
    const doReplace = button('zb-find-ib zb-find-replace', t('editor.search.replace_enter'), [icon('swap')], () => this.replaceOne());
    const doAll = button('zb-find-ib zb-find-replace-all', t('editor.search.replace_all_x_enter', { mod }), [icon('swap'), el('span', 'zb-find-all', t('editor.search.all'))], () => this.replaceEvery());

    this.find.addEventListener('input', () => this.commit());
    this.replace.addEventListener('input', () => this.commit());
    this.find.addEventListener('keydown', (e) => this.onKey(e, false));
    this.replace.addEventListener('keydown', (e) => this.onKey(e, true));

    const findBox = el('div', 'zb-find-box');
    findBox.append(icon('search'), this.find, this.count);
    // The Replace field leads with the swap icon, as the Find field leads with the magnifier (same size and color).
    const replaceBox = el('div', 'zb-find-box');
    replaceBox.append(icon('swap'), this.replace);

    // C: a label, the field, and the buttons in a column of one width, so both fields line up.
    const findRow = el('div', 'zb-find-row');
    const tools = el('span', 'zb-find-tools');
    tools.append(prev, next, close);
    findRow.append(el('span', 'zb-find-label', t('editor.search.find')), findBox, tools);
    this.replaceRow = el('div', 'zb-find-row');
    const repl = el('span', 'zb-find-tools');
    repl.append(doReplace, doAll);
    this.replaceRow.append(el('span', 'zb-find-label', t('editor.search.replace')), replaceBox, repl);
    const options = el('div', 'zb-find-options');
    options.append(this.toggles.caseSensitive, this.toggles.wholeWord, this.toggles.regexp);

    this.dom = el('div', 'zb-find');
    this.dom.setAttribute('role', 'search');
    this.dom.append(findRow, this.replaceRow, options);
    this.setReplace(wantReplace.get(view) ?? false);
    panels.set(view, this);
  }

  mount() {
    this.focusFind();
    this.updateCount();
  }

  update(update: ViewUpdate) {
    if (update.docChanged || update.selectionSet || update.transactions.some((t) => t.effects.some((e) => e.is(setSearchQuery)))) this.updateCount();
  }

  destroy() {
    panels.delete(this.view);
  }

  setReplace(on: boolean) {
    this.replaceMode = on;
    this.replaceRow.hidden = !on;
    this.dom.classList.toggle('is-replace', on);
  }

  focusFind() {
    this.find.focus();
    this.find.select();
  }

  focusReplace() {
    this.replace.focus();
    this.replace.select();
  }

  private query(): SearchQuery {
    const on = (b: HTMLButtonElement) => b.getAttribute('aria-pressed') === 'true';
    return new SearchQuery({
      search: this.find.value,
      replace: this.replace.value,
      caseSensitive: on(this.toggles.caseSensitive),
      wholeWord: on(this.toggles.wholeWord),
      regexp: on(this.toggles.regexp),
    });
  }

  /** Send the fields to the search state, and select the first match from the cursor as the user types. */
  private commit() {
    const q = this.query();
    if (q.eq(getSearchQuery(this.view.state))) return;
    this.view.dispatch({ effects: setSearchQuery.of(q) });
    if (q.search && q.valid) {
      const first = q.getCursor(this.view.state, this.view.state.selection.main.from).next();
      const hit = first.done ? q.getCursor(this.view.state).next() : first;
      if (!hit.done) this.view.dispatch({ selection: { anchor: hit.value.from, head: hit.value.to }, scrollIntoView: true });
    }
    this.updateCount();
  }

  private step(forward: boolean) {
    this.commit();
    (forward ? findNext : findPrevious)(this.view);
    this.updateCount();
  }

  private replaceOne() {
    this.commit();
    replaceNext(this.view);
    this.updateCount();
  }

  private replaceEvery() {
    this.commit();
    replaceAll(this.view);
    this.updateCount();
  }

  close() {
    closeSearchPanel(this.view);
    this.view.focus();
  }

  private onKey(e: KeyboardEvent, inReplace: boolean) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (inReplace) {
        if (e.ctrlKey || e.metaKey) this.replaceEvery();
        else this.replaceOne();
      } else this.step(!e.shiftKey);
    }
  }

  private updateCount() {
    this.count.textContent = matchCount(this.view);
  }
}

/** The search extension of an editor view: the CodeMirror search state with the card at the top. */
export function findBar(): Extension {
  return search({ top: true, createPanel: (view) => new FindPanel(view) });
}

/**
 * Find (replace false) or Find and replace (replace true). The same mode again closes the bar, and the other mode
 * switches it. A new bar starts with the selected text, as most editors do.
 */
export function openFind(view: EditorView, replace: boolean) {
  const panel = panels.get(view);
  if (searchPanelOpen(view.state) && panel) {
    if (panel.replaceMode === replace) {
      panel.close();
      return;
    }
    panel.setReplace(replace);
    if (replace) panel.focusReplace();
    else panel.focusFind();
    return;
  }
  wantReplace.set(view, replace);
  const sel = view.state.selection.main;
  const text = view.state.sliceDoc(sel.from, sel.to);
  if (text && !text.includes('\n')) {
    const q = getSearchQuery(view.state);
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: text, replace: q.replace, caseSensitive: q.caseSensitive, wholeWord: q.wholeWord, regexp: q.regexp })) });
  }
  openSearchPanel(view);
}

/**
 * Find selection (the editor menu, 19.6): Find with the selected text, then the next match. An open bar
 * keeps its mode (Find, or Find and replace) and gets the selected text.
 */
export function findSelection(view: EditorView) {
  const sel = view.state.selection.main;
  const text = view.state.sliceDoc(sel.from, sel.to);
  if (!text || text.includes('\n')) return;
  if (searchPanelOpen(view.state)) {
    const q = getSearchQuery(view.state);
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: text, replace: q.replace, caseSensitive: q.caseSensitive, wholeWord: q.wholeWord, regexp: false })) });
  } else openFind(view, false);
  findNext(view);
}
