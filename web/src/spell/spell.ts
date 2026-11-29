// Spell check with the spell checker of the system (ARCHITECTURE.md section 16).
// The Shell checks the words. The Editor sends the prose of the visible
// lines, keeps the results for each masked line text, and draws a wavy
// underline. The native WebView2 spell check is off (settings.ts).
import { syntaxTree } from '@codemirror/language';
import { Facet, StateEffect, type EditorState, type Line, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { post } from '../bridge';
import { editorUi } from '../editor-ui';
import { claimContextMenu, closeMenu, contextMenuClaimed, showMenu, type MenuItem } from '../widgets/menu';
import { errorSpans, maskLine, plainSkipSpans, skipSpans, SpellBook, type SpellResult, type Span } from './prose';
import { t } from '../i18n';

/** Draw the underlines again. The value is true when a check must also run (the results were reset). */
export const spellRefresh = StateEffect.define<boolean>();

/**
 * True for a view that shows plain text (17.2). Then every word counts,
 * except URLs, e-mail addresses, and paths. Else the markdown syntax tree
 * decides what prose is (16.2).
 */
export const plainSpell = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) });

const CHECK_MS = 300;
/** Lines above and below the viewport that are checked too. */
const MARGIN_LINES = 40;
const MAX_CHUNKS = 400;
const SUGGEST_TIMEOUT_MS = 2000;

const book = new SpellBook();
let enabled = true;
let nextReq = 1;
const plugins = new Set<SpellPlugin>();
const suggestWaits = new Map<string, (words: string[]) => void>();
/** Words that the user added or ignored in this session. They lose the underline at once. */
const accepted = new Set<string>();

function refreshAll(recheck: boolean) {
  for (const p of plugins) p.view.dispatch({ effects: spellRefresh.of(recheck) });
}

/** The `settings.spellcheck` value from the Shell. Off: no underlines and no requests. */
export function setSpellEnabled(on: boolean) {
  if (on === enabled) return;
  enabled = on;
  book.reset();
  refreshAll(on);
}

export function spellEnabled(): boolean {
  return enabled;
}

/** `spellResult` from the Shell. */
export function onSpellResult(reqId: string, results: SpellResult[]) {
  if (book.accept(String(reqId), results) > 0 && enabled) refreshAll(false);
}

/** `spellChanged` from the Shell: the languages, the word list, or the ignore list changed. */
export function onSpellChanged() {
  book.reset();
  accepted.clear();
  refreshAll(true);
}

/** `spellSuggestResult` from the Shell. */
export function onSpellSuggestResult(reqId: string, suggestions: string[]) {
  const done = suggestWaits.get(String(reqId));
  suggestWaits.delete(String(reqId));
  done?.(Array.isArray(suggestions) ? suggestions.slice(0, 8) : []);
}

function suggest(word: string): Promise<string[]> {
  const reqId = `s${nextReq++}`;
  return new Promise((resolve) => {
    suggestWaits.set(reqId, resolve);
    post({ type: 'spellSuggest', reqId, word });
    setTimeout(() => {
      if (suggestWaits.delete(reqId)) resolve([]);
    }, SUGGEST_TIMEOUT_MS);
  });
}

/**
 * The masked prose text (prose.ts) of the lines `first` to `last` (line numbers), in order. One walk of the syntax
 * tree serves all of them. A walk for each line costs time in proportion to the block around the line, so in a
 * large table it cost the square of the rows.
 */
export function maskedLines(state: EditorState, first: number, last: number): { line: Line; masked: string }[] {
  const out: { line: Line; masked: string }[] = [];
  if (first > last) return out;
  const doc = state.doc;
  if (state.facet(plainSpell)) {
    for (let n = first; n <= last; n++) {
      const line = doc.line(n);
      out.push({ line, masked: maskLine(line.text, line.from, plainSkipSpans(line.text, line.from)) });
    }
    return out;
  }
  const skip = skipSpans(syntaxTree(state), doc.line(first).from, doc.line(last).to, (a, b) => state.sliceDoc(a, b));
  // The skipped spans come in document order and do not overlap, so a span that ends before a line also ends
  // before all lines after it.
  let i = 0;
  for (let n = first; n <= last; n++) {
    const line = doc.line(n);
    while (i < skip.length && skip[i].to < line.from) i++;
    let j = i;
    while (j < skip.length && skip[j].from <= line.to) j++;
    out.push({ line, masked: maskLine(line.text, line.from, skip.slice(i, j)) });
  }
  return out;
}

/** The error ranges of a line with its masked text, from the results that the book has. */
function lineErrors(state: EditorState, line: Line, masked: string): Span[] {
  const errors = book.errors(masked);
  if (!errors || !errors.length) return [];
  return errorSpans(line.from, errors).filter((s) => !accepted.has(state.sliceDoc(s.from, s.to)));
}

/**
 * The ranges of the misspelled words in a document range of a view, in document order. The table editor uses them
 * for the rendered cells, because the grid replaces the lines.
 */
export function spellErrorsIn(view: EditorView, from: number, to: number): Span[] {
  if (!enabled) return [];
  const state = view.state;
  const out: Span[] = [];
  for (const { line, masked } of maskedLines(state, state.doc.lineAt(from).number, state.doc.lineAt(to).number))
    for (const s of lineErrors(state, line, masked)) if (s.from >= from && s.to <= to) out.push(s);
  return out;
}

const spellMark = Decoration.mark({ class: 'cm-spell' });

class SpellPlugin {
  decorations: DecorationSet = Decoration.none;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(readonly view: EditorView) {
    plugins.add(this);
    this.decorations = this.build();
    this.schedule();
  }

  update(u: ViewUpdate) {
    let refresh = false;
    let recheck = false;
    for (const tr of u.transactions)
      for (const e of tr.effects)
        if (e.is(spellRefresh)) {
          refresh = true;
          recheck ||= e.value;
        }
    const treeChanged = syntaxTree(u.state) !== syntaxTree(u.startState);
    if (u.docChanged || u.viewportChanged || treeChanged || refresh) this.decorations = this.build();
    if (u.docChanged || u.viewportChanged || treeChanged || recheck) this.schedule();
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.check();
    }, CHECK_MS);
  }

  /** The lines to check, with their masked text: the viewport and a margin. */
  private lines(margin: number): { line: Line; masked: string }[] {
    const { state, viewport } = this.view;
    const doc = state.doc;
    const first = Math.max(1, doc.lineAt(viewport.from).number - margin);
    const last = Math.min(doc.lines, doc.lineAt(viewport.to).number + margin);
    return maskedLines(state, first, last);
  }

  private check() {
    if (!enabled || !plugins.has(this)) return;
    const texts = this.lines(MARGIN_LINES).map((l) => l.masked);
    const chunks = book.chunks(texts).slice(0, MAX_CHUNKS);
    if (!chunks.length) return;
    const reqId = `r${nextReq++}`;
    book.open(reqId, chunks);
    post({ type: 'spell', reqId, chunks });
  }

  private build(): DecorationSet {
    if (!enabled) return Decoration.none;
    const state = this.view.state;
    const out: Range<Decoration>[] = [];
    for (const { line, masked } of this.lines(0)) for (const s of lineErrors(state, line, masked)) out.push(spellMark.range(s.from, s.to));
    return Decoration.set(out, true);
  }

  /** The error range at a position, or null. */
  errorAt(pos: number): Span | null {
    let hit: Span | null = null;
    this.decorations.between(pos, pos, (from, to) => {
      if (from <= pos && pos <= to) hit = { from, to };
    });
    return hit;
  }

  destroy() {
    plugins.delete(this);
    if (this.timer) clearTimeout(this.timer);
  }
}

const spellPlugin = ViewPlugin.fromClass(SpellPlugin, { decorations: (p) => p.decorations });

/** The word around a position: letters, marks, digits, and inner apostrophes or hyphens. */
export function wordAt(state: EditorState, pos: number): Span | null {
  const line = state.doc.lineAt(pos);
  const text = line.text;
  const isWord = (ch: string) => /[\p{L}\p{M}\p{N}]/u.test(ch);
  let a = pos - line.from;
  let b = a;
  const inner = (i: number) => (text[i] === "'" || text[i] === '’' || text[i] === '-') && isWord(text[i - 1] ?? '') && isWord(text[i + 1] ?? '');
  while (a > 0 && (isWord(text[a - 1]) || inner(a - 1))) a--;
  while (b < text.length && (isWord(text[b]) || inner(b))) b++;
  return b > a ? { from: line.from + a, to: line.from + b } : null;
}

/**
 * Open the spell menu for the error at a position of a view. When `force`
 * is set, the word under the position counts as an error (a rendered table
 * cell showed the underline). Return false when there is no error there.
 */
export async function openSpellMenu(view: EditorView, pos: number, x: number, y: number, force = false): Promise<boolean> {
  if (!enabled) return false;
  const plugin = view.plugin(spellPlugin);
  const range = plugin?.errorAt(pos) ?? (force ? wordAt(view.state, pos) : null);
  if (!range) return false;
  const word = view.state.sliceDoc(range.from, range.to);
  // Like the native menu: the word gets the selection, so Cut and Copy work on it.
  view.dispatch({ selection: { anchor: range.from, head: range.to }, userEvent: 'select' });
  const suggestions = await suggest(word);
  // The text can change while the Shell answers.
  if (view.state.sliceDoc(range.from, range.to) !== word) return true;
  const replace = (text: string) => {
    view.focus();
    view.dispatch({ changes: { from: range.from, to: range.to, insert: text }, selection: { anchor: range.from + text.length }, userEvent: 'input.spell' });
  };
  const accept = (type: 'spellAdd' | 'spellIgnore') => {
    accepted.add(word);
    post({ type, word });
    refreshAll(false);
  };
  // The menu shows the top 3 suggestions, a Spelling submenu with all of them,
  // Add to dictionary, Ignore and the spelling settings, then the editor menu as everywhere else.
  const ui = view.state.facet(editorUi);
  const suggestion = (s: string): MenuItem => ({ label: s, strong: true, action: () => replace(s) });
  const none: MenuItem = { label: t('spell.spell.no_suggestions'), disabled: true, action: () => {} };
  const items: MenuItem[] = [
    ...(suggestions.length ? suggestions.slice(0, 3).map(suggestion) : [none]),
    {
      label: t('spell.spell.spelling'),
      submenu: [
        ...(suggestions.length ? suggestions.map(suggestion) : [none]),
        'separator',
        { label: t('spell.spell.add_to_dictionary'), action: () => accept('spellAdd') },
        { label: t('spell.spell.ignore'), action: () => accept('spellIgnore') },
        ...(ui ? (['separator', { label: t('spell.spell.spell_check'), action: () => ui.openSpellSettings() }] as MenuItem[]) : []),
      ],
    },
    ...(ui ? (['separator', ...ui.menuItems(view, x, y)] as MenuItem[]) : []),
  ];
  showMenu(items, x, y, { label: t('spell.spell.spelling'), scroller: view.scrollDOM, onClose: (refocus) => refocus && view.focus() });
  // The selected word would bring the format toolbar, which never sits over a menu (19.6).
  ui?.hideFormatBar();
  return true;
}

/**
 * The spell check extension for an editor view (the main view and the table
 * cell editors). A right-click on an underlined word opens the spell menu.
 * Elsewhere the native menu stays.
 */
export function spellCheck() {
  return [spellPlugin, spellMenuListener];
}

/**
 * The right-click on an underlined word, as a plain listener on the content. Not
 * EditorView.domEventHandlers: CodeMirror skips an event that is already prevented, and a release
 * build of the Tauri shell prevents every contextmenu event in the capture phase
 * (shell-tauri/app/src/lib.rs). Then the spelling menu never opened, and the editor menu came
 * instead.
 */
const spellMenuListener = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {
      view.contentDOM.addEventListener('contextmenu', this.onMenu);
    }
    readonly onMenu = (event: MouseEvent) => {
      if (!enabled || contextMenuClaimed(event) || !(event.target instanceof Element) || !event.target.closest('.cm-spell')) return;
      const pos = this.view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos == null || !this.view.plugin(spellPlugin)?.errorAt(pos)) return;
      claimContextMenu(event);
      closeMenu();
      void openSpellMenu(this.view, pos, event.clientX, event.clientY);
    };
    destroy() {
      this.view.contentDOM.removeEventListener('contextmenu', this.onMenu);
    }
  },
);

/**
 * Wrap the misspelled words in the text of a rendered element (a table
 * cell) with an underline span. Only whole words match.
 */
export function markWords(root: HTMLElement, words: string[]) {
  if (!words.length) return;
  const unique = [...new Set(words)].filter((w) => w && !accepted.has(w));
  if (!unique.length) return;
  const escaped = unique.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${escaped.join('|')})(?![\\p{L}\\p{M}\\p{N}])`, 'gu');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => ((n.parentElement?.closest('code, .katex, .cm-math-inline') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)),
  });
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  for (const node of nodes) {
    const text = node.data;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    let last = 0;
    const frag = document.createDocumentFragment();
    while ((m = re.exec(text))) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const span = document.createElement('span');
      span.className = 'cm-spell';
      span.textContent = m[0];
      frag.appendChild(span);
      last = m.index + m[0].length;
    }
    if (last === 0) continue;
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.replaceWith(frag);
  }
}
