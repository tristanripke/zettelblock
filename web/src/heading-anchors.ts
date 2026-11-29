import type { SyntaxNode } from '@lezer/common';
import type { EditorState } from '@codemirror/state';
import { fragmentParser } from './md/language';
import { outline } from './outline';

const HIDDEN = new Set([
  'HeaderMark', 'EmphasisMark', 'StrikethroughMark', 'HighlightMark',
  'CodeMark', 'LinkMark', 'LinkLabel', 'LinkTitle', 'HTMLTag', 'Comment',
]);

/** The label contributes to an anchor, but its Markdown formatting and link address do not. */
function headingText(source: string): string {
  const text = (node: SyntaxNode) => source.slice(node.from, node.to);
  const inline = (node: SyntaxNode, from = node.from, to = node.to): string => {
    let result = '';
    let pos = from;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.to <= from || child.from >= to) continue;
      result += source.slice(pos, child.from);
      result += render(child);
      pos = child.to;
    }
    return result + source.slice(pos, to);
  };
  const render = (node: SyntaxNode): string => {
    if (HIDDEN.has(node.name)) return '';
    if (node.name === 'Escape') return text(node).slice(1);
    if (node.name === 'Entity') {
      const element = document.createElement('textarea');
      element.innerHTML = text(node);
      return element.value;
    }
    if (node.name === 'Link' || node.name === 'Image') {
      const marks = node.getChildren('LinkMark');
      return marks.length >= 2 ? inline(node, marks[0].to, marks[1].from) : inline(node);
    }
    if (node.name === 'Autolink') {
      const url = node.getChild('URL');
      return url ? text(url) : '';
    }
    return node.firstChild ? inline(node) : text(node);
  };
  return render(fragmentParser.parse(source).topNode).trim();
}

/** Match GitHub-style heading IDs, with duplicate suffixes allocated in document order. */
export function findHeadingAnchor(state: EditorState, anchor: string): number | null {
  const used = new Set<string>();
  for (const heading of outline(state)) {
    const base = headingText(heading.text).toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '').replace(/ /g, '-');
    let id = base;
    for (let suffix = 1; used.has(id); suffix++) id = `${base}-${suffix}`;
    used.add(id);
    if (id === anchor) return heading.line;
  }
  return null;
}
