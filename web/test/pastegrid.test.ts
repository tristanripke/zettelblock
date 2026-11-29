// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { blockToTable, clipboardBlock, gfmCell, onlyBlock } from '../src/md/pastegrid';

describe('clipboardBlock', () => {
  it('reads tab-separated text from a spreadsheet, with a quoted multi-line value', () => {
    expect(clipboardBlock('Name\tAge\r\nAnn\t30\r\n')).toEqual([
      ['Name', 'Age'],
      ['Ann', '30'],
    ]);
    expect(clipboardBlock('a\t"two\nlines"\nc\td')).toEqual([
      ['a', 'two\nlines'],
      ['c', 'd'],
    ]);
  });
  it('fills short rows so that every row has the same columns', () => {
    expect(clipboardBlock('a\tb\tc\nd')).toEqual([
      ['a', 'b', 'c'],
      ['d', '', ''],
    ]);
  });
  it('reads comma-separated lines, but not sentences with commas', () => {
    expect(clipboardBlock('n1,n2\nn3,"n,4"')).toEqual([
      ['n1', 'n2'],
      ['n3', 'n,4'],
    ]);
    expect(clipboardBlock('Hello, world\nAgain, here')).toBeNull();
    expect(clipboardBlock('a,b\nc,d,e')).toBeNull();
    expect(clipboardBlock('one,line')).toBeNull();
  });
  it('reads the first HTML table when the text has no block', () => {
    const html = '<p>x</p><table><tr><th>h1</th><th>h2</th></tr><tr><td>v<br>1</td><td> v  2 </td></tr></table>';
    expect(clipboardBlock('h1 h2 v1 v2', html)).toEqual([
      ['h1', 'h2'],
      ['v\n1', 'v 2'],
    ]);
  });
  it('is null for one value or plain text', () => {
    expect(clipboardBlock('just text')).toBeNull();
    expect(clipboardBlock('only\n')).toBeNull();
    expect(clipboardBlock('a\tb')).toEqual([['a', 'b']]);
  });
});

describe('onlyBlock (a paste on a normal line)', () => {
  it('takes a clean spreadsheet block, with or without its HTML table', () => {
    expect(onlyBlock('Name\tAge\nAnn\t30\n')).toBe(true);
    expect(onlyBlock('a\tb\nc\td', '<meta charset="utf-8"><table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>')).toBe(true);
  });
  it('leaves tab-indented code and ragged lines alone', () => {
    expect(onlyBlock('\tif (x) {\n\t\treturn 1;\n\t}')).toBe(false);
    expect(onlyBlock('\tone\n\ttwo')).toBe(false);
    expect(onlyBlock('a\tb\tc\nd\te')).toBe(false);
  });
  it('leaves a part of a web page with text and a table to the HTML paste', () => {
    expect(onlyBlock('Intro\na\tb\nc\td', '<p>Intro</p><table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>')).toBe(false);
  });
});

describe('markdown from a block', () => {
  it('escapes pipes and turns line breaks into <br>', () => {
    expect(gfmCell('a|b')).toBe('a\\|b');
    expect(gfmCell('one\ntwo')).toBe('one<br>two');
  });
  it('makes a table with the first row as its header', () => {
    expect(blockToTable([
      ['Name', 'Note'],
      ['Ann', 'a|b'],
    ])).toBe('| Name | Note |\n| ---- | ---- |\n| Ann  | a\\|b |');
  });
});
