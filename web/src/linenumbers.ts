// Line numbers (ARCHITECTURE.md 5, setting `lineNumbers`). styles.css puts the gutter in the left
// margin, so the text column does not move.
import type { Extension } from '@codemirror/state';
import { BlockType, GutterMarker, gutters, lineNumbers, lineNumberWidgetMarker } from '@codemirror/view';

class NumberMarker extends GutterMarker {
  constructor(readonly line: number) {
    super();
  }

  eq(other: GutterMarker): boolean {
    return other instanceof NumberMarker && other.line === this.line;
  }

  toDOM(): Node {
    return document.createTextNode(String(this.line));
  }
}

/**
 * The line number gutter. A block that the preview draws in place of its source lines (a table,
 * math, frontmatter) shows the number of its first line, so the numbers do not jump without a sign.
 * Not "fixed": a fixed gutter gets an inline position: sticky. The lines wrap, so nothing scrolls sideways.
 */
export function lineNumberGutter(): Extension {
  return [
    gutters({ fixed: false }),
    lineNumbers(),
    lineNumberWidgetMarker.of((view, _widget, block) => (block.type === BlockType.WidgetRange ? new NumberMarker(view.state.doc.lineAt(block.from).number) : null)),
  ];
}
