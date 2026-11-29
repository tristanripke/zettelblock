// Headings of a document, from the syntax tree.
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';

export interface Heading {
  level: number;
  text: string;
  line: number;
}

export function outline(state: EditorState): Heading[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 500) ?? syntaxTree(state);
  const headings: Heading[] = [];
  tree.iterate({
    enter(node) {
      const m = /^(ATX|Setext)Heading(\d)$/.exec(node.name);
      if (m) {
        const line = state.doc.lineAt(node.from);
        let text = state.sliceDoc(node.from, node.to);
        if (m[1] === 'ATX') text = text.replace(/^\s*#{1,6}\s*/, '').replace(/\s+#+\s*$/, '');
        else text = text.split('\n')[0];
        headings.push({ level: Number(m[2]), text: text.trim(), line: line.number });
        return false;
      }
      return node.name === 'Document' || node.name === 'Blockquote' || node.name === 'ListItem' ||
        node.name === 'BulletList' || node.name === 'OrderedList';
    },
  });
  return headings;
}

/** Find the line of a heading by its text. Exact match first, then a case-insensitive match, then a substring. */
export function findHeading(state: EditorState, text: string): number | null {
  const want = text.trim().replace(/^#+\s*/, '');
  const all = outline(state);
  const lower = want.toLowerCase();
  const hit =
    all.find((h) => h.text === want) ??
    all.find((h) => h.text.toLowerCase() === lower) ??
    all.find((h) => h.text.toLowerCase().includes(lower));
  return hit ? hit.line : null;
}
