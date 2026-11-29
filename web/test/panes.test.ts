import { describe, expect, it } from 'vitest';
import { across, canSplit, down, edgePanes, flatTabs, moveTab, paneOfTab, panesOf, parseLayout, removeTab, shapeOf, topDividers, topPanes, type PaneLeaf, type PaneNode } from '../src/panes';

const pane = (id: string, ...tabIds: string[]): PaneLeaf => ({ type: 'pane', id, tabIds, showing: tabIds[0] });
const row = (id: string, ...children: PaneNode[]): PaneNode => ({ type: 'split', id, dir: 'row', sizes: children.map(() => 1), children });
const col = (id: string, ...children: PaneNode[]): PaneNode => ({ type: 'split', id, dir: 'column', sizes: children.map(() => 1), children });

let next = 0;
const ids = { pane: () => `p${++next}`, split: () => `s${++next}` };

describe('the pane tree', () => {
  it('reads a layout, and drops wrong parts', () => {
    const good = row('s', pane('a', 't1', 't2'), col('c', pane('b', 't3'), pane('d', 't4')));
    expect(parseLayout(good)).toEqual(good);
    expect(parseLayout(null)).toBeNull();
    expect(parseLayout({ type: 'pane', id: 'a', tabIds: [] })).toBeNull();
    // A tab shows once, and a wrong `showing` falls back to the first tab.
    const twice = parseLayout(row('s', { ...pane('a', 't1'), showing: 'nope' }, pane('b', 't1', 't2')));
    expect(twice && panesOf(twice).map((p) => [p.tabIds, p.showing])).toEqual([[['t1'], 't1'], [['t2'], 't2']]);
    // A split with one good child gives way to it, and a wrong size becomes 1.
    expect(parseLayout(row('s', pane('a', 't1'), pane('b')))).toEqual(pane('a', 't1'));
    expect((parseLayout({ ...row('s', pane('a', 't1'), pane('b', 't2')), sizes: [-1, 'x'] }) as { sizes: number[] }).sizes).toEqual([1, 1]);
  });

  it('counts across and down, and finds the panes along the top and the edges', () => {
    const tree = row('s', pane('a', 't1'), col('c', pane('b', 't2'), row('r', pane('d', 't3'), pane('e', 't4'))));
    expect([across(tree), down(tree)]).toEqual([3, 2]);
    expect(flatTabs(tree)).toEqual(['t1', 't2', 't3', 't4']);
    expect(topPanes(tree).map((p) => p.id)).toEqual(['a', 'b']);
    expect(edgePanes(tree, 'left').map((p) => p.id)).toEqual(['a']);
    expect(edgePanes(tree, 'right').map((p) => p.id)).toEqual(['b', 'e']);
    expect(topDividers(tree).map((d) => [d.split.id, d.index])).toEqual([['s', 1]]);
    expect(shapeOf(tree)).toBe('s:row(a,c:column(b,r:row(d,e)))');
  });

  it('splits a pane beside itself, and joins a split of the same direction', () => {
    const one = pane('a', 't1', 't2');
    const two = moveTab(one, 't2', 'a', 'right', undefined, ids)!;
    expect(two.type === 'split' && two.dir).toBe('row');
    expect(panesOf(two).map((p) => p.tabIds)).toEqual([['t1'], ['t2']]);
    const three = moveTab(row('s', pane('a', 't1', 't2'), pane('b', 't3')), 't2', 'a', 'left', undefined, ids) as { sizes: number[]; children: PaneNode[] };
    expect(three.children.length).toBe(3);
    expect(three.sizes).toEqual([0.5, 0.5, 1]);
    expect(panesOf(three as unknown as PaneNode).map((p) => p.tabIds)).toEqual([['t2'], ['t1'], ['t3']]);
    const below = moveTab(row('s', pane('a', 't1', 't2'), pane('b', 't3')), 't3', 'a', 'bottom', undefined, ids)!;
    expect(panesOf(below).map((p) => p.tabIds)).toEqual([['t1', 't2'], ['t3']]);
    expect(below.type === 'split' && below.dir).toBe('column');
  });

  it('refuses a move past 3 across or 3 down, and a tab alone in its pane cannot split it', () => {
    const three = row('s', pane('a', 't1', 't5'), pane('b', 't2'), pane('c', 't3'));
    expect(canSplit(three, 't1', 'a', 'right')).toBe(false);
    expect(canSplit(three, 't1', 'a', 'bottom')).toBe(true);
    // A tab alone in its pane leaves that pane, so the count stays 3.
    expect(canSplit(three, 't2', 'c', 'right')).toBe(true);
    const tall = col('s', pane('a', 't1', 't5'), pane('b', 't2'), pane('c', 't3'));
    expect(canSplit(tall, 't1', 'a', 'top')).toBe(false);
    expect(canSplit(tall, 't1', 'a', 'left')).toBe(true);
    expect(canSplit(pane('a', 't1'), 't1', 'a', 'right')).toBe(false);
    expect(canSplit(pane('a', 't1', 't2'), 'nope', 'a', 'right')).toBe(false);
  });

  it('joins a pane at an index, and an emptied pane goes away', () => {
    const tree = row('s', pane('a', 't1', 't2', 't3'), pane('b', 't4'));
    const within = moveTab(tree, 't1', 'a', null, 3, ids)!;
    expect(paneOfTab(within, 't1')?.tabIds).toEqual(['t2', 't3', 't1']);
    expect(paneOfTab(moveTab(tree, 't3', 'a', null, 0, ids)!, 't3')?.tabIds).toEqual(['t3', 't1', 't2']);
    const joined = moveTab(tree, 't4', 'a', null, 1, ids)!;
    expect(joined).toEqual({ ...pane('a', 't1', 't4', 't2', 't3'), showing: 't4' });
    const left = moveTab(tree, 't1', 'b', null, undefined, ids)!;
    expect(panesOf(left).map((p) => [p.tabIds, p.showing])).toEqual([[['t2', 't3'], 't2'], [['t4', 't1'], 't1']]);
  });

  it('closing a tab shows a neighbor in the same pane, and closing the last tab removes the pane and collapses the split', () => {
    const tree = row('s', { ...pane('a', 't1', 't2', 't3'), showing: 't3' }, col('c', pane('b', 't4'), pane('d', 't5')));
    expect(paneOfTab(removeTab(tree, 't3')!, 't2')?.showing).toBe('t2');
    const one = removeTab(tree, 't4')!;
    expect(shapeOf(one)).toBe('s:row(a,d)');
    // A split left with a child of its own direction takes that child's children.
    const nested = row('s', pane('a', 't1'), col('c', pane('b', 't2'), row('r', pane('d', 't3'), pane('e', 't4'))));
    expect(shapeOf(removeTab(nested, 't2')!)).toBe('s:row(a,d,e)');
    expect((removeTab(nested, 't2') as { sizes: number[] }).sizes).toEqual([1, 0.5, 0.5]);
    expect(removeTab(pane('a', 't1'), 't1')).toBeNull();
  });
});
