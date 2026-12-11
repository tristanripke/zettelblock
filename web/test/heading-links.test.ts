// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { Doc, type DocHost } from '../src/doc';
import { markdownSupport } from '../src/md/language';
import { linkAt, openLink } from '../src/md/links';
import { findHeading } from '../src/outline';
import { findHeadingAnchor } from '../src/heading-anchors';
import { classifyLink } from '../src/paths';
import { runOp } from '../src/agent';
import { fullyParsed, parseView } from './parsed-state';

const state = (text: string) => EditorState.create({ doc: text, extensions: [markdownSupport()] });

describe('heading anchor lookup', () => {
  it.each([
    ['## 1. Goals', '1-goals'],
    ['## Editor (web)', 'editor-web'],
    ['## CLI (`zblock`)', 'cli-zblock'],
    ['## **Bold** and *italic*', 'bold-and-italic'],
    ['## [Link label](https://example.com)', 'link-label'],
    ['## Escaped \\*star\\*', 'escaped-star'],
    ['## Café Über 中文', 'café-über-中文'],
    ['## A &amp; B &#xE9;', 'a--b-é'],
    ['## <em>Heading</em>', 'heading'],
    ['Heading text\n============', 'heading-text'],
    ['## A_b-c', 'a_b-c'],
  ])('resolves %s', (text, anchor) => {
    expect(findHeadingAnchor(state(text), anchor)).toBe(1);
  });

  it('assigns distinct IDs to duplicate headings and suffix collisions', () => {
    const doc = state('# Same\n# Same\n# Same-1\n# Same\n');
    expect(findHeadingAnchor(doc, 'same')).toBe(1);
    expect(findHeadingAnchor(doc, 'same-1')).toBe(2);
    expect(findHeadingAnchor(doc, 'same-1-1')).toBe(3);
    expect(findHeadingAnchor(doc, 'same-2')).toBe(4);
  });

  it('resolves a percent-encoded target after link classification', () => {
    const link = classifyLink('#caf%C3%A9');
    expect(link.kind).toBe('anchor');
    expect(findHeadingAnchor(state('# Café'), link.target)).toBe(1);
  });

  it('ignores apparent headings in code blocks', () => {
    const doc = state('```\n# Hidden\n```\n# Visible\n');
    expect(findHeadingAnchor(doc, 'hidden')).toBeNull();
    expect(findHeadingAnchor(doc, 'visible')).toBe(4);
  });

  it('does not use substring matching for an anchor', () => {
    expect(findHeadingAnchor(state('# Heading text'), 'heading')).toBeNull();
  });

  it('rebuilds IDs after a heading changes', () => {
    const before = state('# Old heading');
    const after = before.update({ changes: { from: 2, to: before.doc.length, insert: 'New heading' } }).state;
    expect(findHeadingAnchor(after, 'old-heading')).toBeNull();
    expect(findHeadingAnchor(after, 'new-heading')).toBe(1);
  });

  it('resolves every link in the architecture contents', () => {
    const text = readFileSync('../docs/ARCHITECTURE.md', 'utf8');
    // The document is long, so the parse must not stop at the time budget of the outline.
    const doc = fullyParsed(state(text));
    const contents = text.slice(text.indexOf('## Contents'), text.indexOf('## 1.'));
    const targets = [...contents.matchAll(/\]\(#([^)]+)\)/g)].map((match) => match[1]);
    expect(targets).toHaveLength(20);
    for (const target of targets) expect(findHeadingAnchor(doc, target), target).not.toBeNull();
  });

  it('keeps heading-text lookup unchanged', () => {
    const doc = state('# 1. Goals\n# Other section\n');
    expect(findHeading(doc, '1. Goals')).toBe(1);
    expect(findHeading(doc, 'GOALS')).toBe(1);
    expect(findHeading(doc, '1-goals')).toBeNull();
  });
});

let doc: Doc | undefined;
afterEach(() => {
  doc?.destroy();
  doc = undefined;
  vi.restoreAllMocks();
});

function mount(text: string) {
  const host: DocHost = {
    options: { lineNumbers: false, wordCount: false, renderHtml: true },
    writeAcks: false,
    extensions: [],
    geometryChanged() {},
    undoOutside() {},
    showHistory() {},
    agentChanged() {},
    recoveryAction() {},
  };
  doc = new Doc('heading-links', text, '/notes.md', '/', document.body, host);
  // The links are drawn from the syntax tree, which a busy machine may not have finished.
  parseView(doc.view);
  return doc;
}

describe('heading link navigation', () => {
  it('scrolls when the user clicks a rendered contents link', () => {
    const current = mount('Intro\n\n[Goals](#1-goals)\n\n## 1. Goals\n');
    const scroll = vi.spyOn(current, 'scrollToLine').mockImplementation(() => {});
    const link = current.view.dom.querySelector<HTMLElement>('[data-link-target="1-goals"]');
    expect(link).not.toBeNull();
    link!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    expect(scroll).toHaveBeenCalledWith(5);
  });

  it('uses the anchor lookup for a raw Markdown link', () => {
    const current = mount('[Goals](#1-goals)\n\n## 1. Goals\n');
    const scroll = vi.spyOn(current, 'scrollToLine').mockImplementation(() => {});
    const link = linkAt(current.view, 3);
    expect(link).toEqual({ kind: 'anchor', target: '1-goals' });
    openLink(current.view, link!.kind, link!.target);
    expect(scroll).toHaveBeenCalledWith(3);
  });

  it('keeps local wikilinks and agent commands on heading-text lookup', () => {
    const current = mount('[[#1. Goals]]\n\n## 1. Goals\n');
    const scroll = vi.spyOn(current, 'scrollToLine').mockImplementation(() => {});
    const link = linkAt(current.view, 4);
    expect(link).toEqual({ kind: 'heading', target: '1. Goals' });
    openLink(current.view, link!.kind, link!.target);
    expect(scroll).toHaveBeenCalledWith(3);
    expect(runOp(current, 'scrollTo', { heading: 'Goals' })).toEqual({ line: 3 });
  });

  it('scrolls when the user clicks a rendered local wikilink', () => {
    const current = mount('Intro\n\n[[#1. Goals]]\n\n## 1. Goals\n');
    const scroll = vi.spyOn(current, 'scrollToLine').mockImplementation(() => {});
    const link = current.view.dom.querySelector<HTMLElement>('[data-link-target="1. Goals"]');
    expect(link).not.toBeNull();
    link!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    expect(scroll).toHaveBeenCalledWith(5);
  });

  it('does not scroll for an unknown anchor', () => {
    const current = mount('# Actual heading\n');
    const scroll = vi.spyOn(current, 'scrollToLine').mockImplementation(() => {});
    openLink(current.view, 'anchor', 'missing');
    expect(scroll).not.toHaveBeenCalled();
  });
});
