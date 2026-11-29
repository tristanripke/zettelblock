import { EditorSelection, EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { blockActive, clearInline, headingLevel, inlineActive, linkAt, parsePrefix, removeLink, setLink, toggleBlock, toggleInline, type BlockFormat, type InlineFormat } from '../src/format';
import { markdownSupport } from '../src/md/language';

/** A state with the selection between [ and ] (or a cursor at |). */
function make(text: string): EditorState {
  const a = text.indexOf('[');
  const b = text.indexOf(']');
  const c = text.indexOf('|');
  let doc = text;
  let selection;
  if (c >= 0) {
    doc = text.replace('|', '');
    selection = EditorSelection.cursor(c);
  } else {
    doc = text.replace('[', '').replace(']', '');
    selection = EditorSelection.range(a, b - 1);
  }
  return EditorState.create({ doc, selection, extensions: [markdownSupport()] });
}

function inline(text: string, f: InlineFormat): string {
  const s = make(text);
  const tr = toggleInline(s, f);
  return tr ? s.update(tr).state.doc.toString() : s.doc.toString();
}

function block(doc: string, f: BlockFormat, from = 0, to = from): string {
  const s = EditorState.create({ doc, selection: EditorSelection.range(from, to), extensions: [markdownSupport()] });
  const tr = toggleBlock(s, f);
  return tr ? s.update(tr).state.doc.toString() : doc;
}

describe('inline formats (5.2)', () => {
  it('wraps the selection, and removes the marks when all of it has the format', () => {
    expect(inline('say [hello] now', 'bold')).toBe('say **hello** now');
    expect(inline('say [**hello**] now', 'bold')).toBe('say hello now');
    expect(inline('say **[hello]** now', 'bold')).toBe('say hello now');
  });

  it('takes the word at the cursor when there is no selection', () => {
    expect(inline('say hel|lo now', 'italic')).toBe('say *hello* now');
    expect(inline('say *hel|lo* now', 'italic')).toBe('say hello now');
  });

  it('applies the format to all of a mixed selection, merging the parts that have it', () => {
    expect(inline('[one **two** three]', 'bold')).toBe('**one two three**');
    expect(inline('[one **two**] three', 'bold')).toBe('**one two** three');
  });

  it('works for every inline format', () => {
    expect(inline('[x]', 'strikethrough')).toBe('~~x~~');
    expect(inline('[x]', 'highlight')).toBe('==x==');
    expect(inline('[x]', 'inlineCode')).toBe('`x`');
    expect(inline('[~~x~~]', 'strikethrough')).toBe('x');
    expect(inline('[==x==]', 'highlight')).toBe('x');
    expect(inline('[`x`]', 'inlineCode')).toBe('x');
  });

  it('formats each line of a selection over several lines, without the spaces at the ends', () => {
    expect(inline('[one\ntwo ]', 'bold')).toBe('**one**\n**two** ');
  });

  it('inserts empty marks at a cursor with no word', () => {
    const s = make('a |');
    const tr = toggleInline(s, 'bold')!;
    const next = s.update(tr).state;
    expect(next.doc.toString()).toBe('a ****');
    expect(next.selection.main.head).toBe(4);
  });

  it('is one change, so one undo takes it back', () => {
    const s = make('[one] two');
    const tr = toggleInline(s, 'bold')!;
    expect(s.update(tr).changes.length).toBeGreaterThan(0);
    expect(tr.userEvent).toBe('input.format');
  });
});

describe('block formats (5.2)', () => {
  it('sets and removes headings', () => {
    expect(block('Title', 'heading2')).toBe('## Title');
    expect(block('## Title', 'heading2')).toBe('Title');
    expect(block('# Title', 'heading3')).toBe('### Title');
    expect(block('- item', 'heading1')).toBe('# item');
  });

  it('makes lists of each kind and removes them when all lines have that kind', () => {
    expect(block('one\ntwo', 'bulletList', 0, 7)).toBe('- one\n- two');
    expect(block('- one\n- two', 'bulletList', 0, 11)).toBe('one\ntwo');
    expect(block('one\ntwo', 'numberedList', 0, 7)).toBe('1. one\n2. two');
    expect(block('- one\ntwo', 'numberedList', 0, 9)).toBe('1. one\n2. two');
    expect(block('one', 'taskList')).toBe('- [ ] one');
    expect(block('- [x] one', 'taskList')).toBe('one');
    expect(block('- one\n- [x] two', 'taskList', 0, 15)).toBe('- [ ] one\n- [x] two');
  });

  it('keeps the indent of a nested item', () => {
    expect(block('  - one', 'numberedList')).toBe('  1. one');
  });

  it('quotes lines and removes one quote level', () => {
    expect(block('one\ntwo', 'quote', 0, 7)).toBe('> one\n> two');
    expect(block('> - one', 'quote')).toBe('- one');
  });

  it('turns a line into normal text', () => {
    expect(block('## Title', 'normalText')).toBe('Title');
    expect(block('> - [ ] task', 'normalText')).toBe('task');
  });

  it('reads the prefix of a line', () => {
    expect(parsePrefix('> - [x] a')).toMatchObject({ quote: '> ', list: 'bullet', task: 'x' });
    expect(parsePrefix('   12. a')).toMatchObject({ indent: '   ', list: 'numbered' });
    expect(parsePrefix('#tag')).toMatchObject({ heading: 0 });
  });
});

describe('links (5.2)', () => {
  it('finds the link at the cursor, makes one, and removes it', () => {
    const s = make('see [the docs](https://zettelblock.app/d|ocs) now');
    const at = linkAt(s)!;
    expect(at).toMatchObject({ text: 'the docs', url: 'https://zettelblock.app/docs' });
    expect(s.update(removeLink(s, at)).state.doc.toString()).toBe('see the docs now');
    const t = make('see [here] now');
    expect(t.update(setLink(t, 'here', 'notes/a b.md', null)).state.doc.toString()).toBe('see [here](<notes/a b.md>) now');
    expect(t.update(setLink(t, '', '#heading', null)).state.doc.toString()).toBe('see [#heading](#heading) now');
  });
});

describe('the state of the toolbar and Clear formatting', () => {
  it('is on only when all of the selection has the inline format', () => {
    expect(inlineActive(make('say **[hello]** now'), 'bold')).toBe(true);
    expect(inlineActive(make('say [**hello** now]'), 'bold')).toBe(false);
    expect(inlineActive(make('say **hel|lo** now'), 'bold')).toBe(true);
    expect(inlineActive(make('say *[hello]* now'), 'bold')).toBe(false);
  });

  it('is on only when all lines have the block format', () => {
    const state = (doc: string, from: number, to: number) => EditorState.create({ doc, selection: EditorSelection.range(from, to), extensions: [markdownSupport()] });
    expect(blockActive(state('- one\n- two', 0, 11), 'bulletList')).toBe(true);
    expect(blockActive(state('- one\ntwo', 0, 9), 'bulletList')).toBe(false);
    expect(headingLevel(state('## A\n## B', 0, 9))).toBe(2);
    expect(headingLevel(state('## A\nB', 0, 6))).toBeNull();
    expect(headingLevel(state('plain', 0, 0))).toBe(0);
  });

  it('removes every inline format in the selection, as one change', () => {
    const s = make('a [**bold** and *it* ~~st~~ ==hi== `code`] z');
    const tr = clearInline(s);
    expect(tr && s.update(tr).state.doc.toString()).toBe('a bold and it st hi code z');
    expect(clearInline(make('plain [text] here'))).toBeNull();
  });
});
