// What the editor asks of the window UI: the editor menu, the spell check settings and the format toolbar
// (ARCHITECTURE.md 19.8). The window UI gives it to each document as a facet, so the editor modules do not import the
// window UI, and a view without it, such as a view in a test, simply has no menu.
import { Facet } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { MenuItem } from './widgets/menu';

export interface EditorUi {
  /** Open the editor menu (Cut, Copy, Paste and the rest) for `view` at a point of the window. */
  openMenu(view: EditorView, x: number, y: number): void;
  /** The items of the editor menu, for a menu that shows its own items above them, such as the spelling menu. */
  menuItems(view: EditorView, x: number, y: number): MenuItem[];
  /** Open Settings at the spell check section. */
  openSpellSettings(): void;
  /** Hide the format toolbar, so that it never sits over a menu. */
  hideFormatBar(): void;
}

/**
 * The window UI of a view, or null. Each document sets it among its extensions. The editor of a table cell has its own
 * extensions, so the table gives the cell the value of its own view (md/table.ts).
 */
export const editorUi = Facet.define<EditorUi, EditorUi | null>({
  combine: (values) => values[0] ?? null,
  static: true,
});
