// The drawn cells of a table (ARCHITECTURE.md section 12): the text of each cell that is not in edit mode, the
// alignment of the columns, the long words that may break, and the spelling underlines. The table controller
// (table-controller.ts) owns the model and the cell elements, and this part reads them through RenderHost.
import type { EditorView } from '@codemirror/view';
import { markWords, spellErrorsIn } from '../spell/spell';
import { renderInline } from './render';
import * as M from './table-model';

/** A word longer than this (a URL, pasted code) may break inside its column. */
const LONG_WORD = 30;
const LONG_WORD_RE = new RegExp(`\\S{${LONG_WORD + 1},}`, 'g');

/**
 * Put each word longer than LONG_WORD into a span that may break anywhere (table.css). The column then neither grows
 * to fit it nor lets it run out, and normal words stay whole.
 */
function markLongWords(root: HTMLElement) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n.nodeValue?.length ?? 0) > LONG_WORD) nodes.push(n as Text);
  for (const node of nodes) {
    const text = node.nodeValue ?? '';
    LONG_WORD_RE.lastIndex = 0;
    if (!LONG_WORD_RE.test(text)) continue;
    LONG_WORD_RE.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let at = 0;
    for (let m = LONG_WORD_RE.exec(text); m; m = LONG_WORD_RE.exec(text)) {
      if (m.index > at) frag.appendChild(document.createTextNode(text.slice(at, m.index)));
      const span = document.createElement('span');
      span.className = 'cm-long-word';
      span.textContent = m[0];
      frag.appendChild(span);
      at = m.index + m[0].length;
    }
    if (at < text.length) frag.appendChild(document.createTextNode(text.slice(at)));
    node.replaceWith(frag);
  }
}

/** A CSV field with more characters than this wraps in its cell. Shorter fields stay on one line. */
const CSV_LONG_FIELD = 40;

/** What the drawn cells read from their table. The table controller is the host. */
export interface RenderHost {
  view(): EditorView;
  model(): M.TableModel;
  /** The cell elements, by row and column. */
  cells(): HTMLElement[][];
  /** The text format of the source: a GFM table, or a CSV or TSV file (17.4). */
  dialect(): M.TableDialect;
  /** The folder of the document, for relative images and links, or null when it has none. */
  dir(): string | null;
  /** Render HTML in the cells (5.1). */
  html(): boolean;
  /** The cell with the open cell editor, which the drawing leaves alone. */
  active(): { readonly row: number; readonly col: number } | null;
  /** The position of the table start in the main document, or -1. */
  tableFrom(): number;
}

export class TableRender {
  constructor(private readonly host: RenderHost) {}

  private get view() {
    return this.host.view();
  }
  private get model() {
    return this.host.model();
  }
  private get cells() {
    return this.host.cells();
  }
  private get dialect() {
    return this.host.dialect();
  }
  private get dir() {
    return this.host.dir();
  }
  private get html() {
    return this.host.html();
  }
  private get active() {
    return this.host.active();
  }
  private tableFrom() {
    return this.host.tableFrom();
  }

  applyAligns() {
    this.cells.forEach((row) => row.forEach((td, c) => (td.style.textAlign = this.model.aligns[c] ?? '')));
  }

  /** The text and the misspelled words of a cell, as the cell shows them now. renderSpell skips a cell whose key is the same. */
  private readonly spellShown = new WeakMap<HTMLElement, string>();
  /** True while a cell shows its text without its spelling underlines (renderStatic without words). */
  unmarked = true;

  private spellKey(r: number, c: number, words: string[]): string {
    return `${this.model.rows[r]?.cells[c]?.raw ?? ''}\u0000${words.join('\u0001')}`;
  }

  /**
   * The misspelled words of each cell in the rows `first` to `last`, in document order, from one look at the lines
   * of these rows. A look for each cell cost the square of the rows in a large table. A CSV grid has no spell check
   * (17.2), and a table without a position has no words.
   */
  spellWords(first = 0, last = this.model.rows.length - 1): (r: number, c: number) => string[] {
    const words: string[][][] = [];
    const rows = this.model.rows;
    const base = this.tableFrom();
    if (this.dialect.kind !== 'csv' && base >= 0 && rows[first] && rows[last] && first <= last) {
      const spans = spellErrorsIn(this.view, base + rows[first].from, base + rows[last].to);
      // The spans and the cells are both in document order, so one pass assigns each span to its cell.
      let i = 0;
      for (let r = first; r <= last; r++) {
        words[r] = rows[r].cells.map((cell) => {
          const out: string[] = [];
          if (cell.to <= cell.from) return out;
          const from = base + cell.from;
          const to = base + cell.to;
          while (i < spans.length && spans[i].from < from) i++;
          for (let j = i; j < spans.length && spans[j].from < to; j++) if (spans[j].to <= to) out.push(this.view.state.sliceDoc(spans[j].from, spans[j].to));
          return out;
        });
      }
    }
    return (r, c) => words[r]?.[c] ?? [];
  }

  /**
   * Render a cell that is not in edit mode. With `words` (spellWords), underline these misspelled words. The main
   * view checks the table lines, so the words come from there (spell/spell.ts). Pass `words` only after a view
   * update, when the table position is known.
   */
  renderStatic(r: number, c: number, words: string[] | null = null) {
    const td = this.cells[r]?.[c];
    if (!td) return;
    const content = td.firstElementChild as HTMLElement;
    content.textContent = '';
    this.spellShown.delete(td);
    const cell = this.model.rows[r]?.cells[c];
    // A CSV field shows its text as is. A GFM cell renders inline markdown.
    if (this.dialect.kind === 'csv') {
      const text = this.dialect.unescape(cell?.raw ?? '');
      content.textContent = text;
      // Short values stay on one line. Only long text wraps (table.css).
      content.classList.toggle('is-long', text.length > CSV_LONG_FIELD);
      markLongWords(content);
      return;
    }
    content.appendChild(renderInline(M.unescapeCell(cell?.raw ?? ''), { dir: this.dir, html: this.html }));
    markLongWords(content);
    if (!words) {
      this.unmarked = true;
      // The cell shows what it would show with no misspelled words, so renderSpell draws it again only if it has some.
      this.spellShown.set(td, this.spellKey(r, c, []));
      return;
    }
    if (words.length) markWords(content, words);
    this.spellShown.set(td, this.spellKey(r, c, words));
  }

  /**
   * Render the cells that are not in edit mode again, with the spelling underlines. Only a cell whose text or
   * misspelled words changed is drawn again: drawing all of them on each key made typing in a table of several
   * pages slow (about 170 ms a key with 600 cells).
   */
  renderSpell() {
    // Spell check is off in CSV cells (17.2). This also keeps edits in a large grid fast.
    if (this.dialect.kind === 'csv') return;
    const words = this.spellWords();
    for (let r = 0; r < this.cells.length; r++) {
      for (let c = 0; c < this.model.columns; c++) {
        if (this.active && this.active.row === r && this.active.col === c) continue;
        const td = this.cells[r]?.[c];
        if (td && this.spellShown.get(td) === this.spellKey(r, c, words(r, c))) continue;
        this.renderStatic(r, c, words(r, c));
      }
    }
    this.unmarked = false;
  }
}
