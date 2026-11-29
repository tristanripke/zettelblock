// Link clicks: rendered links send `openLink` to the Shell.
import { syntaxTree } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { docContext } from './context';
import { parseWikiInner } from './syntax';
import { classifyLink, cleanDestination, type LinkKind } from '../paths';

export function openLink(view: EditorView, kind: string, target: string) {
  const ctx = view.state.facet(docContext);
  if (kind === 'anchor') ctx.scrollToAnchor(target);
  else if (kind === 'heading') ctx.scrollToHeading(target);
  else ctx.openLink(kind as LinkKind, target);
}

/** Open the link that `el` (or a parent of it) holds. Return true on success. */
export function openFromElement(view: EditorView, el: EventTarget | null): boolean {
  if (!(el instanceof Element)) return false;
  const link = el.closest<HTMLElement>('[data-link-target]');
  if (!link) return false;
  openLink(view, link.dataset.linkKind ?? 'url', link.dataset.linkTarget ?? '');
  return true;
}

/** Find the link at a document position (for Ctrl+click on raw text). */
export function linkAt(view: EditorView, pos: number): { kind: string; target: string } | null {
  const tree = syntaxTree(view.state);
  for (const side of [1, -1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(pos, side);
    for (; node; node = node.parent) {
      const text = (from: number, to: number) => view.state.sliceDoc(from, to);
      if (node.name === 'Link') {
        const url = node.getChild('URL');
        if (url) return classifyLink(text(url.from, url.to));
      } else if (node.name === 'Wikilink' || node.name === 'WikiEmbed') {
        const off = node.name === 'WikiEmbed' ? 3 : 2;
        const info = parseWikiInner(text(node.from + off, node.to - 2));
        return info.file ? { kind: 'wiki', target: info.target } : { kind: 'heading', target: info.heading };
      } else if (node.name === 'Autolink' || node.name === 'URL') {
        if (node.parent?.name === 'Link' || node.parent?.name === 'Image') continue;
        return { kind: 'url', target: cleanDestination(text(node.from, node.to).replace(/^<|>$/g, '')) };
      }
    }
  }
  return null;
}

export const linkHandlers = EditorView.domEventHandlers({
  mousedown(event, view) {
    if (event.button !== 0) return false;
    // A rendered link opens on click and does not move the cursor.
    if (openFromElement(view, event.target)) {
      event.preventDefault();
      return true;
    }
    if (event.ctrlKey || event.metaKey) {
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos == null) return false;
      const link = linkAt(view, pos);
      if (link) {
        openLink(view, link.kind, link.target);
        event.preventDefault();
        return true;
      }
    }
    return false;
  },
});
