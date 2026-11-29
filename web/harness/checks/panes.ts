// The panesCheck group of the test page: npm run harness -- --only panesCheck.
import { EditorView } from '@codemirror/view';
import { across, paneById, type PaneNode, paneOfTab, type PaneSide, panesOf, topPanes } from '../../src/panes';
import { shellCall, ui } from '../../src/ui/store';
import { MAC, TAURI } from '../env';
import { until } from '../kit';
import { active, dirty, fakePanesCollapsed, fakeTree, fakeUntitled, fakeWindow, order } from '../shell/state';
import { closeDoc, openDoc, resetFakePanes, settle, showDoc, simulateFileDrag, tabStateSoon } from '../shell/tabs';
import { send } from '../shell/transport';
import { sendWindowState } from '../shell/window';

/** The panes: the tree on the page, the title row, the dividers, the drag and the file drag. */
export async function panesCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  if (!TAURI) return ['PASS panes need the chrome row: this preset has none'];
  type Host = { render(): void; canEdge(tabId: string | null, paneId: string, side: PaneSide): boolean; dropTargetAt(x: number, y: number, tabId: string | null): { kind: string; paneId: string; side?: string } | null };
  const zb = (window as unknown as { zettelblock: { panes: Host; docs: Map<string, { view: EditorView; host: HTMLElement }>; ui: typeof ui } }).zettelblock;
  const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel);
  const qa = <T extends HTMLElement = HTMLElement>(sel: string) => [...document.querySelectorAll<T>(sel)];
  const paneEl = (id: string) => q(`.zb-pane[data-pane="${id}"]`)!;
  const tree = () => ui.tabs.tree();
  const paneIds = () => panesOf(tree()).map((p) => p.id);
  const move = async (tabId: string, paneId: string, side: PaneSide | null, index?: number) => {
    await shellCall('paneMoveTab', { tabId, paneId, side, ...(index !== undefined ? { index } : {}) });
    await settle();
  };
  const pointer = (type: string, target: Element, x: number, y: number, id: number) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y, pointerId: id }));
  const tabEl = (tabId: string) => q(`.zb-tab[data-tab="${tabId}"]`)!;
  const zbPanesRefresh = () => (zb.panes as unknown as { refresh(): void }).refresh();
  const center = (el: Element) => {
    const r = el.getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2] as const;
  };

  resetFakePanes();
  await settle(() => paneIds().length === 1);
  // Enough tabs to fill the panes.
  for (let i = order.length; i < 6; i++) openDoc(`pane-doc-${i}`, `# Pane doc ${i}\n\n${'A line of text.\n\n'.repeat(120)}`, `C:\\Panes\\pane-doc-${i}.md`);
  showDoc(order[0]);
  await settle(() => order.every((id) => zb.docs.has(id)) && !!zb.docs.get(order[0])?.host.classList.contains('is-active'));
  const [t0, t1, t2, t3, t4] = order;

  check(paneIds().length === 1 && !q('.zb-chrome.is-tiled') && !q('.zb-divider') && !!q('.zb-chrome .zb-bar') && getComputedStyle(q('.zb-bar')!).display === 'contents', 'one pane: the title row has no bar of its own and there is no divider');

  // Split right: a scrolled document keeps its place.
  const scroller = zb.docs.get(t0)!.view.scrollDOM;
  scroller.scrollTop = 300;
  const scrolled = scroller.scrollTop;
  await move(t1, paneIds()[0], 'right');
  await settle(() => paneIds().length === 2);
  const [left, right] = paneIds();
  check(paneIds().length === 2 && qa('.zb-divider').length === 1 && !!q('.zb-chrome.is-tiled'), 'a tab moved to the right edge makes a second pane');
  check(paneEl(right).contains(zb.docs.get(t1)!.host) && paneEl(left).contains(zb.docs.get(t0)!.host), 'each document lives in the body of its pane');
  check(zb.docs.get(t0)!.host.classList.contains('is-active') && zb.docs.get(t1)!.host.classList.contains('is-active'), 'both panes show a document at the same time');
  check(Math.abs(scroller.scrollTop - scrolled) < 40, `the other document keeps its scroll place (${scrolled} to ${scroller.scrollTop})`);
  const barWidth = (id: string) => q(`.zb-bar[data-pane="${id}"]`)!.getBoundingClientRect();
  check(barWidth(left).left >= paneEl(left).getBoundingClientRect().left - 1 && Math.abs(barWidth(right).left - paneEl(right).getBoundingClientRect().left) < 0.5 && barWidth(right).right <= q('.zb-cog')!.getBoundingClientRect().left + 0.5, `the tab bars of the title row start where their panes start and end before the cog (right pane at ${barWidth(right).left.toFixed(1)} and ${paneEl(right).getBoundingClientRect().left.toFixed(1)} px)`);
  const label = (tabId: string) => getComputedStyle(tabEl(tabId)).color;
  const box = (tabId: string) => getComputedStyle(tabEl(tabId)).boxShadow;
  check(label(t1) !== label(t0) && box(t1) === 'none' && box(t0) === 'none', 'the active pane shows through a brighter tab label, with no accent');
  const controls = q('.zb-cog')!;
  check(controls.parentElement === q('.zb-chrome') && controls.getBoundingClientRect().left >= paneEl(right).getBoundingClientRect().left, 'the cog stays in the title row, outside the bars and over the last pane');

  // A click on the editor of the other pane makes it active, and the Shell hears it.
  pointer('pointerdown', zb.docs.get(t0)!.view.contentDOM, 5, 5, 3);
  await settle(() => ui.tabs.focusedPaneId === left && active === t0);
  check(ui.tabs.focusedPaneId === left && active === t0, 'a click in a pane makes it the active pane, and the Shell shows its tab');

  // A lower pane has its tab bar at its own top.
  await move(t2, left, null);
  await move(t3, right, null);
  await move(t3, right, 'bottom');
  await settle(() => !!paneOfTab(tree(), t3) && !!q(`.zb-pane[data-pane="${paneOfTab(tree(), t3)!.id}"] .zb-pane-bar`));
  const lower = paneOfTab(tree(), t3)!.id;
  const lowerBar = q(`.zb-pane[data-pane="${lower}"] .zb-pane-bar`)!;
  check(!lowerBar.hidden && lowerBar.contains(tabEl(t3)) && !q(`.zb-bar[data-pane="${lower}"]`) && paneEl(lower).querySelector('.zb-pane-bar')!.getBoundingClientRect().top >= q('.zb-chrome')!.getBoundingClientRect().bottom, 'a lower pane has its tab bar at its own top, not in the title row');

  // The limit: 3 across. Edges that cannot split do not light up.
  await move(t4, left, null);
  await move(t4, left, 'left');
  await settle(() => across(tree()) === 3);
  const first = paneOfTab(tree(), t4)!.id;
  check(across(tree()) === 3 && !zb.panes.canEdge(t0, paneOfTab(tree(), t0)!.id, 'right') && !zb.panes.canEdge(t0, first, 'left'), 'at 3 across, no pane can split sideways');
  const firstBody = paneEl(first).querySelector('.zb-pane-body')!.getBoundingClientRect();
  check(zb.panes.dropTargetAt(firstBody.left + 3, firstBody.top + firstBody.height / 2, t0) === null, 'the edge at the limit gives no drop target');
  check(zb.panes.dropTargetAt(firstBody.left + firstBody.width / 2, firstBody.top + firstBody.height / 2, t0)?.kind === 'join', 'the center of another pane joins it');

  // The drag: the highlight, the insertion mark, Esc.
  const list = tabEl(t0).closest('.zb-tabs')!;
  const [sx, sy] = center(tabEl(t0));
  const zoneOn = () => q('.zb-drop-zone.is-on');
  const mark = q('.zb-drop-mark')!;
  pointer('pointerdown', tabEl(t0), sx, sy, 8);
  pointer('pointermove', list, firstBody.left + firstBody.width / 2, firstBody.top + firstBody.height / 2, 8);
  await settle(() => !!zoneOn());
  const onPane = zoneOn()!.getBoundingClientRect();
  check(!!zoneOn() && Math.abs(onPane.width - firstBody.width) < 2 && Math.abs(onPane.height - firstBody.height) < 2, `the highlight covers a pane the tab would join (${onPane.width.toFixed(0)} of ${firstBody.width.toFixed(0)} px)`);
  check(getComputedStyle(zoneOn()!).borderTopColor !== 'rgba(0, 0, 0, 0)' && /color-mix|rgba|color\(/.test(getComputedStyle(zoneOn()!).backgroundColor) && getComputedStyle(zoneOn()!).pointerEvents === 'none', 'the highlight has a soft fill and a thin outline, and takes no clicks');
  // It has its final place at once, and only
  // its opacity moves. For another zone the old one fades out where it is, and a new one fades in.
  const fades = getComputedStyle(zoneOn()!);
  check(fades.transitionProperty === 'opacity' && Math.abs(parseFloat(fades.transitionDuration) - 0.14) < 0.001, `only the opacity of the highlight changes (${fades.transitionProperty}, ${fades.transitionDuration})`);
  const firstZone = zoneOn()!;
  const otherPane = panesOf(tree()).find((p) => p.id !== first && !p.tabIds.includes(t0))!.id;
  const otherBody = paneEl(otherPane).querySelector('.zb-pane-body')!.getBoundingClientRect();
  pointer('pointermove', list, otherBody.left + otherBody.width / 2, otherBody.top + otherBody.height / 2, 8);
  const nextZone = zoneOn();
  const nextBox = nextZone?.getBoundingClientRect();
  check(!!nextZone && nextZone !== firstZone && !firstZone.classList.contains('is-on') && firstZone.isConnected && !!nextBox && Math.abs(nextBox.left - otherBody.left) < 1 && Math.abs(nextBox.width - otherBody.width) < 1, 'at another zone the old highlight fades out where it is, and a new one is at its final place at once');
  // The old highlight fades out, then leaves the page.
  await until(() => !firstZone.isConnected, 2000);
  check(!firstZone.isConnected, 'the old highlight leaves the page after its fade');
  const [bx, by] = center(tabEl(t4));
  pointer('pointermove', list, bx + 40, by, 8);
  await settle(() => mark.classList.contains('is-on'));
  check(mark.classList.contains('is-on') && !!!zoneOn(), 'over a tab bar the insertion mark shows instead');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settle(() => !mark.classList.contains('is-on'));
  const beforeUp = JSON.stringify(tree());
  pointer('pointerup', list, bx + 40, by, 8);
  // The release has gone through: the check reads that nothing moved.
  await settle();
  check(!mark.classList.contains('is-on') && JSON.stringify(tree()) === beforeUp && !document.body.classList.contains('zb-tab-dragging'), 'Esc cancels the drag: nothing moves');

  // A real drop on the tab bar joins that pane at the mark.
  const [s2x, s2y] = center(tabEl(t0));
  pointer('pointerdown', tabEl(t0), s2x, s2y, 9);
  pointer('pointermove', list, bx - 30, by, 9);
  pointer('pointerup', list, bx - 30, by, 9);
  await settle(() => paneOfTab(tree(), t0)?.id === first && paneOfTab(tree(), t0)?.showing === t0);
  check(paneOfTab(tree(), t0)?.id === first && paneOfTab(tree(), t0)?.showing === t0, 'a drop on a tab bar joins that pane, and the tab shows');

  // The divider moves, a double-click resets it, and the Shell keeps both.
  const divider = q('.zb-divider')!;
  const [dx, dy] = center(divider);
  const split = tree() as { type: string; id: string; sizes: number[] };
  pointer('pointerdown', divider, dx, dy, 10);
  divider.dispatchEvent(new PointerEvent('pointermove', { clientX: dx + 40, clientY: dy, pointerId: 10 }));
  divider.dispatchEvent(new PointerEvent('pointerup', { clientX: dx + 40, clientY: dy, pointerId: 10 }));
  const shellSizes = () => (fakeTree as { sizes?: number[] }).sizes ?? [];
  await settle(() => shellSizes()[0] !== shellSizes()[1]);
  const fakeSizes = shellSizes();
  check(split.type === 'split' && fakeSizes[0] !== fakeSizes[1], `a divider drag changes the sizes, and the Shell gets them on release (${fakeSizes.map((s) => s.toFixed(2)).join(', ')})`);
  divider.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  await settle(() => shellSizes().every((s) => s === 1));
  const reset = (fakeTree as { sizes?: number[] }).sizes ?? [];
  check(reset.every((s) => s === 1), 'a double-click resets the divider');

  // The menu moves are the same moves.
  check(typeof zb.panes.canEdge(t0, first, 'top') === 'boolean' && zb.panes.canEdge(t4, paneOfTab(tree(), t4)!.id, 'top') === paneOfTab(tree(), t4)!.tabIds.length > 1, 'a tab alone in its pane cannot split that pane');

  // A file from outside: the same zones.
  const rightmost = paneIds()[paneIds().length - 1];
  const rb = paneEl(rightmost).querySelector('.zb-pane-body')!.getBoundingClientRect();
  send({ type: 'fileDrag', phase: 'over', x: rb.left + rb.width / 2, y: rb.top + rb.height - 3 });
  await settle(() => !!zoneOn());
  check(!!zoneOn() && Math.abs(zoneOn()!.getBoundingClientRect().height - rb.height / 2) < 2, 'a dragged file lights up the same zone as a tab');
  send({ type: 'fileDrag', phase: 'leave' });
  await settle(() => !zoneOn());
  check(!!!zoneOn(), 'the highlight goes when the file leaves');
  const beforeDrop = panesOf(tree()).length;
  await simulateFileDrag([[rb.left + rb.width / 2, rb.top + rb.height - 3]], 10);
  await settle(() => panesOf(tree()).length === beforeDrop + 1 && /^dropped-/.test(active));
  check(panesOf(tree()).length === beforeDrop + 1 && !!!zoneOn() && /^dropped-/.test(active), 'a file dropped at an edge opens in a new pane there');
  await shellCall('closeTab', { tabId: active });
  await settle(() => panesOf(tree()).length === beforeDrop);
  check(panesOf(tree()).length === beforeDrop, 'closing the last tab of a pane removes the pane');

  // A hidden tab that an agent changes gets a dot, until it shows.
  const hidden = panesOf(tree()).flatMap((p) => p.tabIds.filter((id) => id !== p.showing))[0];
  if (hidden) {
    const reqId = 'pane-agent';
    send({ type: 'request', reqId, op: 'insert', docId: hidden, args: { text: 'An agent line.\n', at: 'end' } });
    await settle(() => !!tabEl(hidden)?.querySelector('.zb-changed'));
    check(!!tabEl(hidden)?.querySelector('.zb-changed'), 'a tab that does not show gets a dot when an agent changes it');
    tabEl(hidden).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 1, clientY: 1, pointerId: 11 }));
    tabEl(hidden).dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: 1, clientY: 1, pointerId: 11 }));
    await settle(() => active === hidden && !tabEl(hidden)?.querySelector('.zb-changed'));
    check(!tabEl(hidden)?.querySelector('.zb-changed'), 'the dot goes when the tab shows');
  }

  // A narrow window: only the active pane. The others return when there is room.
  const app = q('.zb-app')!;
  const shownPane = ui.tabs.focusedPaneId;
  const collapsed = (on: boolean) => !!q('.zb-panes.is-collapsed') === on && fakePanesCollapsed === on;
  app.style.width = '600px';
  await settle(() => collapsed(true));
  check(!!q('.zb-panes.is-collapsed') && qa('.zb-chrome .zb-bar').length === 1 && !!q(`.zb-bar[data-pane="${shownPane}"]`) && fakePanesCollapsed, 'a narrow window shows only the active pane, and tells the Shell');
  check(getComputedStyle(paneEl(shownPane)).visibility === 'visible' && paneIds().filter((id) => id !== shownPane).every((id) => getComputedStyle(paneEl(id)).visibility === 'hidden'), 'the other panes are hidden');
  // A tab that shows in a hidden pane gets the dot too: the user cannot see that edit either.
  const unseen = panesOf(tree()).find((p) => p.id !== shownPane)!.showing!;
  send({ type: 'request', reqId: 'pane-agent-2', op: 'insert', docId: unseen, args: { text: 'An agent line.\n', at: 'end' } });
  await settle(() => ui.tabs.list().find((tab) => tab.tabId === unseen)?.changed === true);
  check(ui.tabs.list().find((tab) => tab.tabId === unseen)?.changed === true, 'an agent edit on a tab in a hidden pane marks it');
  app.style.width = '';
  await settle(() => collapsed(false));
  check(!q('.zb-panes.is-collapsed') && qa('.zb-chrome .zb-bar').length === topPanes(tree()).length && !fakePanesCollapsed, 'the panes return when there is room');
  check(!tabEl(unseen)?.querySelector('.zb-changed'), 'the dot goes when that pane returns');

  // Calls of zblock without a target land in the focused tab that the user is working in. The Shell must always know that tab, also in a narrow window.
  const others = panesOf(tree()).filter((p) => p.id !== ui.tabs.focusedPaneId);
  const target = others[0];
  pointer('pointerdown', paneEl(target.id).querySelector('.zb-pane-body')!, 5, 5, 12);
  await settle(() => active === target.showing && ui.tabs.activeTabId === target.showing);
  check(active === target.showing && ui.tabs.activeTabId === target.showing, `a click in a pane tells the Shell its tab (${active})`);
  const button = q(`.zb-pane[data-pane="${others[1]?.id}"] .zb-new, .zb-bar[data-pane="${others[1]?.id}"] .zb-new`);
  if (button && others[1]) {
    const before = order.length;
    button.click();
    await settle(() => order.length === before + 1 && paneOfTab(tree(), active)?.id === others[1].id);
    check(order.length === before + 1 && paneOfTab(tree(), active)?.id === others[1].id, 'the + button of a pane opens the new sheet there, and it is the focused tab');
    await shellCall('closeTab', { tabId: active });
    await settle(() => order.length === before);
  }
  app.style.width = '600px';
  await settle(() => collapsed(true));
  const solo = () => q('.zb-pane.is-solo');
  const shownDoc = () => solo()?.querySelector<HTMLElement>('.zb-view.is-active')?.dataset.docId;
  check(shownDoc() === active, `in a narrow window the pane that shows holds the focused tab (${shownDoc()})`);
  const elsewhere = panesOf(tree()).find((p) => p.id !== ui.tabs.focusedPaneId)!;
  await shellCall('focusTab', { tabId: elsewhere.showing! });
  await settle(() => shownDoc() === elsewhere.showing && active === elsewhere.showing);
  check(shownDoc() === elsewhere.showing && active === elsewhere.showing && !!q(`.zb-bar[data-pane="${elsewhere.id}"]`), 'in a narrow window a tab of a hidden pane brings its pane, and the Shell and the page agree');
  app.style.width = '';
  await settle(() => collapsed(false));
  check(ui.tabs.focusedPaneId === elsewhere.id && active === elsewhere.showing, 'the focused tab stays when the panes return');

  // The panes never push the window buttons aside. 3 across at small sizes, with the window
  // buttons on either side: they keep their full place, and only the panes share what is left.
  const frame = q('.zb-app')!.parentElement!;
  const savedFrame = frame.style.cssText;
  const chromeOk = (where: string) => {
    const row = q('.zb-chrome')!.getBoundingClientRect();
    const box = (el: Element) => el.getBoundingClientRect();
    const parts = qa('.zb-chrome > .zb-controls, .zb-chrome > .zb-cog');
    const partsIn = parts.length >= 2 && parts.every((p) => box(p).left >= row.left - 0.5 && box(p).right <= row.right + 0.5);
    const buttons = qa('.zb-control');
    const fullButtons = buttons.length > 0 && buttons.every((b) => box(b).width >= 20 && box(b).left >= row.left - 0.5 && box(b).right <= row.right + 0.5);
    const barsClear = qa('.zb-chrome .zb-bar').every((b) => parts.every((p) => box(b).width === 0 || box(b).right <= box(p).left + 0.5 || box(b).left >= box(p).right - 0.5));
    // Inside each bar: the arrows and the + button never overlap, and all stay inside the bar.
    const inBars = !q('.zb-chrome.is-tiled') || qa('.zb-chrome .zb-bar').every((bar) => {
      const items = [...bar.querySelectorAll('.zb-new, .zb-strip.is-overflowing .zb-arrow')];
      return items.every((a, i) => box(a).left >= box(bar).left - 0.5 && box(a).right <= box(bar).right + 0.5 && items.slice(i + 1).every((b) => box(a).right <= box(b).left + 0.5 || box(b).right <= box(a).left + 0.5));
    });
    const collapsed = !!q('.zb-panes.is-collapsed');
    const app = box(q('.zb-app')!);
    const panesIn = collapsed || qa('.zb-pane').every((p) => box(p).width >= 169 && box(p).left >= app.left - 0.5 && box(p).right <= app.right + 0.5);
    check(partsIn && fullButtons && barsClear && inBars && panesIn, `${where}: the window controls are whole, nothing overlaps, and ${collapsed ? 'only the active pane shows' : 'each pane has its minimum'} (controls ${partsIn && fullButtons}, bars ${barsClear}, inside ${inBars}, panes ${panesIn})`);
  };
  resetFakePanes();
  await settle(() => paneIds().length === 1);
  await move(t1, paneIds()[0], 'right');
  await move(t2, paneIds()[0], 'right');
  await settle(() => across(tree()) === 3);
  check(across(tree()) === 3, 'three panes across for the size checks');
  const layouts = [
    ['right', { side: 'right', buttons: ['minimize', 'maximize', 'close'], style: 'windows' }],
    ['left', { side: 'left', buttons: ['close', 'minimize', 'maximize'], style: 'yaru' }],
  ] as const;
  const savedLayout = fakeWindow.buttonLayout;
  for (const [side, buttonLayout] of layouts) {
    sendWindowState({ buttonLayout });
    await settle();
    for (const width of [1000, 900, 800, 730, 640]) {
      frame.style.width = `${width}px`;
      frame.style.flex = 'none';
      // The page has laid out the new width and told the Shell whether the panes collapse.
      await settle(() => fakePanesCollapsed === !!q('.zb-panes.is-collapsed'));
      chromeOk(`${width} px, buttons on the ${side}`);
    }
  }
  sendWindowState({ buttonLayout: savedLayout });
  // Three panes that need more than the window has collapse, also above 720 px.
  frame.style.width = '730px';
  await settle(() => fakePanesCollapsed === !!q('.zb-panes.is-collapsed'));
  const reserve = qa('.zb-chrome > .zb-controls, .zb-chrome > .zb-cog').reduce((sum, p) => sum + p.getBoundingClientRect().width, 0);
  const need = 3 * 170 + reserve + 2;
  check((730 < need) === !!q('.zb-panes.is-collapsed'), `at 730 px the panes ${730 < need ? 'collapse' : 'still fit'}: they need ${need.toFixed(0)} px`);
  frame.style.cssText = savedFrame;
  await settle(() => fakePanesCollapsed === !!q('.zb-panes.is-collapsed'));

  // The line in the row
  // and the line below have the same box and the same x.
  frame.style.width = '1000px';
  frame.style.flex = 'none';
  await settle(() => fakePanesCollapsed === !!q('.zb-panes.is-collapsed'));
  const rowLines = qa('.zb-row-divider').map((d) => d.getBoundingClientRect().left);
  const bodyLines = qa('.is-row > .zb-divider').map((d) => d.getBoundingClientRect().left);
  check(rowLines.length === 2 && rowLines.every((x) => bodyLines.some((y) => Math.abs(x - y) < 0.02)), `the divider in the title row lies exactly over the one below (${rowLines.map((x) => x.toFixed(2)).join(', ')} and ${bodyLines.map((x) => x.toFixed(2)).join(', ')})`);

  // Two tabs
  // in a narrow last pane: selecting one brings it in view, by the smallest distance.
  const lastPane = paneIds()[paneIds().length - 1];
  await move(t3, lastPane, null);
  await move(t4, lastPane, null);
  await settle(() => !!paneById(tree(), lastPane)?.tabIds.includes(t4));
  const narrowList = () => q(`.zb-bar[data-pane="${lastPane}"] .zb-tabs`)!;
  const fullyInView = (tabId: string) => {
    const l = narrowList().getBoundingClientRect();
    const r = tabEl(tabId).getBoundingClientRect();
    return r.left >= l.left - 0.5 && r.right <= l.right + 0.5;
  };
  const clickTab = async (tabId: string) => {
    const [x, y] = center(tabEl(tabId));
    pointer('pointerdown', tabEl(tabId), x, y, 13);
    pointer('pointerup', tabEl(tabId), x, y, 13);
    await settle(() => active === tabId && paneById(tree(), lastPane)?.showing === tabId);
  };
  const lastTabs = paneById(tree(), lastPane)!.tabIds;
  for (const tabId of [lastTabs[0], lastTabs[lastTabs.length - 1], lastTabs[0]]) {
    await clickTab(tabId);
    check(fullyInView(tabId) && active === tabId, `a selected tab in a narrow bar is fully in view (${tabId}, list ${narrowList().clientWidth} px, tab ${tabEl(tabId).getBoundingClientRect().width.toFixed(0)} px, scroll ${narrowList().scrollLeft.toFixed(0)})`);
  }
  const before2 = narrowList().scrollLeft;
  await clickTab(lastTabs[1]);
  const width2 = tabEl(lastTabs[1]).getBoundingClientRect().width;
  check(narrowList().scrollLeft - before2 <= width2 + 1, `it moves by no more than the width of a tab (${(narrowList().scrollLeft - before2).toFixed(0)} of ${width2.toFixed(0)} px)`);
  // A tab is never wider than the room for it, and its close button is inside the list.
  frame.style.width = '730px';
  await settle(() => fakePanesCollapsed === !!q('.zb-panes.is-collapsed'));
  const showing = paneById(tree(), lastPane)!.showing!;
  const closeBox = tabEl(showing).querySelector('.zb-close')!.getBoundingClientRect();
  const listBox = narrowList().getBoundingClientRect();
  check(!q('.zb-panes.is-collapsed') && tabEl(showing).getBoundingClientRect().width <= narrowList().clientWidth + 0.5, `a tab is no wider than its bar's list (${tabEl(showing).getBoundingClientRect().width.toFixed(0)} of ${narrowList().clientWidth} px)`);
  check(fullyInView(showing) && closeBox.right <= listBox.right + 0.5 && closeBox.left >= listBox.left - 0.5, 'after a resize the selected tab and its close button are in view');
  // The unsaved tab indicator shows in the title row and in a lower bar,
  // and the dot of an agent change has its own place.
  frame.style.width = '1000px';
  await settle(() => fakePanesCollapsed === !!q('.zb-panes.is-collapsed'));
  await move(t2, paneOfTab(tree(), t1)!.id, 'bottom');
  await settle(() => !!q('.zb-pane-bar:not([hidden])')?.querySelector(`.zb-tab[data-tab="${t2}"]`));
  const lowerTab = t2;
  const rowTab = t1;
  for (const tabId of [rowTab, lowerTab]) dirty.add(tabId);
  tabStateSoon();
  await settle(() => [rowTab, lowerTab].every((id) => tabEl(id).classList.contains('is-dirty')));
  const dotOf = (tabId: string) => tabEl(tabId).querySelector<HTMLElement>('.zb-dirty')!;
  const dotShows = (tabId: string) => tabEl(tabId).classList.contains('is-dirty') && getComputedStyle(dotOf(tabId)).display === 'block' && dotOf(tabId).getBoundingClientRect().width === 7;
  check(!!q('.zb-chrome')!.querySelector(`.zb-tab[data-tab="${rowTab}"]`) && dotShows(rowTab), 'a tab with unsaved text shows its dot in the title row');
  check(!!q('.zb-pane-bar:not([hidden])')?.querySelector(`.zb-tab[data-tab="${lowerTab}"]`) && dotShows(lowerTab), 'a tab with unsaved text shows its dot in a lower bar');
  check(getComputedStyle(tabEl(lowerTab).querySelector('.zb-close')!).visibility === 'hidden', 'the dot takes the place of the close button until a hover');
  ui.tabs.markChanged(lowerTab);
  zbPanesRefresh();
  await settle(() => !!tabEl(lowerTab).querySelector('.zb-changed'));
  const both = tabEl(lowerTab).querySelector('.zb-changed')!.getBoundingClientRect();
  const unsaved = dotOf(lowerTab).getBoundingClientRect();
  const bothColors = getComputedStyle(tabEl(lowerTab).querySelector('.zb-changed')!).backgroundColor !== getComputedStyle(dotOf(lowerTab)).backgroundColor;
  check(both.right <= unsaved.left && both.width > 0 && bothColors && both.left < tabEl(lowerTab).querySelector('.zb-tab-title')!.getBoundingClientRect().left, 'the dot of an agent change sits before the name, in another color, and does not hide the unsaved dot');
  ui.tabs.clearChanged(lowerTab);
  for (const tabId of [rowTab, lowerTab]) dirty.delete(tabId);
  tabStateSoon();
  await settle(() => [rowTab, lowerTab].every((id) => !tabEl(id).classList.contains('is-dirty')));
  // The dot shows only when there is something to save that has not been saved.
  const beforeSheet = active;
  await shellCall('new', {});
  await settle(() => /^untitled-/.test(active) && zb.docs.has(active) && !!q(`.zb-tab[data-tab="${active}"]`));
  const sheet = active;
  const noDot = (tabId: string) => !tabEl(tabId).classList.contains('is-dirty') && getComputedStyle(dotOf(tabId)).display === 'none';
  check(/^untitled-/.test(sheet) && noDot(sheet), 'a new empty untitled tab has no dot');
  zb.docs.get(sheet)!.view.dispatch({ changes: { from: 0, insert: 'Some text.' } });
  // The edit has gone through the page and the Shell.
  await settle();
  check(dotShows(sheet), 'the first text brings the dot');
  // The page sends the text of an untitled tab to the Shell, and no autosave waits to run: the dot must stay after both.
  // `timer` is the autosave timer of the Doc class (web/src/doc.ts), so a rename there must change this read too.
  await settle(() => fakeUntitled.get(sheet) === 'Some text.' && (zb.docs.get(sheet) as unknown as { timer: unknown }).timer === null);
  check(dotShows(sheet) && fakeUntitled.get(sheet) === 'Some text.', 'after its text went to the Shell, the dot stays');
  const fullText = () => zb.docs.get(sheet)!.view.state.doc.length;
  zb.docs.get(sheet)!.view.dispatch({ changes: { from: 0, to: fullText(), insert: '' } });
  // Only the edit itself: the Shell must have the empty text at once.
  await settle();
  check(noDot(sheet) && fakeUntitled.get(sheet) === '', 'text deleted back to empty takes the dot away, and the Shell has it at once');
  zb.docs.get(sheet)!.view.dispatch({ changes: { from: 0, insert: 'Some text.' } });
  await settle(() => dotShows(sheet));

  // Every way of closing a tab with unsaved text asks,
  // and Cancel keeps the tab. An empty untitled tab closes with no question.
  const dialogOpen = () => !!q('.zb-dialog-backdrop:not([hidden]) .zb-dialog-button');
  const asks = async (what: string, act: () => void) => {
    act();
    await settle(dialogOpen);
    const dialog = q('.zb-dialog-backdrop:not([hidden])');
    const choices = qa<HTMLButtonElement>('.zb-dialog-button').map((b) => b.dataset.choice);
    qa<HTMLButtonElement>('.zb-dialog-button').find((b) => b.dataset.choice === 'cancel')?.click();
    await settle(() => !dialogOpen());
    check(!!dialog && ['save', 'discard', 'cancel'].every((c) => choices.includes(c)) && order.includes(sheet), `${what} asks with Save, Don't save and Cancel, and Cancel keeps the tab (${choices.join(', ')})`);
  };
  await asks('the × on the tab', () => tabEl(sheet).querySelector<HTMLButtonElement>('.zb-close')!.click());
  await asks('a middle click', () => tabEl(sheet).dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })));
  await asks('the tab menu', () => {
    tabEl(sheet).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 20 }));
    qa('.zb-menu .zb-menu-item, .zb-menu button, .zb-menu [role="menuitem"]').find((item) => item.textContent?.trim() === 'Close')?.click();
  });
  showDoc(sheet);
  await settle(() => !!zb.docs.get(sheet)?.host.classList.contains('is-active'));
  await asks('Ctrl+W', () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ctrlKey: !MAC, metaKey: MAC, bubbles: true, cancelable: true })));
  // Close others: the sheet goes first, so Cancel stops it before any other tab closes.
  await move(sheet, paneIds()[0], null, 0);
  await asks('Close other tabs', () => void shellCall('closeOtherTabs', { tabId: beforeSheet }));
  // The last tab of a pane: alone in its pane it still asks, and the pane stays.
  await move(sheet, paneOfTab(tree(), beforeSheet)!.id, 'bottom');
  await settle();
  const lonePane = paneOfTab(tree(), sheet)!;
  check(lonePane.tabIds.length === 1, 'the sheet is alone in its pane');
  await asks('closing the last tab of a pane', () => tabEl(sheet).querySelector<HTMLButtonElement>('.zb-close')!.click());
  check(paneOfTab(tree(), sheet)?.id === lonePane.id, 'Cancel keeps the pane too');
  zb.docs.get(sheet)!.view.dispatch({ changes: { from: 0, to: zb.docs.get(sheet)!.view.state.doc.length, insert: '' } });
  await settle(() => noDot(sheet));
  tabEl(sheet).querySelector<HTMLButtonElement>('.zb-close')!.click();
  // The tab is gone, or a question shows.
  await settle(() => !order.includes(sheet) || dialogOpen());
  check(!q('.zb-dialog-backdrop:not([hidden])') && !order.includes(sheet), 'an empty untitled tab closes with no question');
  showDoc(beforeSheet);
  await settle(() => !!zb.docs.get(beforeSheet)?.host.classList.contains('is-active'));
  // An arrow brings the next tab, not past it.
  const arrow = q<HTMLButtonElement>(`.zb-bar[data-pane="${lastPane}"] .zb-strip.is-overflowing .zb-arrow:not(:disabled)`);
  if (arrow) {
    // The arrow scrolls smoothly: wait for the end of the scroll.
    let scrolled = false;
    narrowList().addEventListener('scrollend', () => (scrolled = true), { once: true });
    arrow.click();
    await settle(() => scrolled);
    const inView = paneById(tree(), lastPane)!.tabIds.filter(fullyInView);
    check(inView.length >= 1, `after an arrow a whole tab is in view (${inView.join(', ')})`);
  }
  frame.style.cssText = savedFrame;
  await settle(() => fakePanesCollapsed === !!q('.zb-panes.is-collapsed'));

  // Back to one pane: the row is as it was.
  resetFakePanes();
  await settle(() => paneIds().length === 1);
  for (const id of order.filter((x) => x.startsWith('pane-doc-'))) closeDoc(id);
  await settle(() => ![...zb.docs.keys()].some((x) => x.startsWith('pane-doc-')));
  check(!q('.zb-chrome.is-tiled') && !q('.zb-row-divider'), 'with one pane again, the title row is as it was');

  // A pane left alone after an uneven split kept flex 0.85 and
  // filled 85 % of the window. Each time: the pane ends where the window ends.
  const fills = (what: string) => {
    const app = q('.zb-app')!.getBoundingClientRect();
    const shown = qa('.zb-pane').filter((p) => getComputedStyle(p).visibility !== 'hidden');
    const right = Math.max(...shown.map((p) => p.getBoundingClientRect().right));
    const body = Math.max(...shown.map((p) => p.querySelector('.zb-pane-body')!.getBoundingClientRect().right));
    check(Math.abs(right - app.right) < 1 && Math.abs(body - app.right) < 1, `${what}: the panes reach the right edge of the window (${right.toFixed(0)} of ${app.right.toFixed(0)} px)`);
  };
  for (let i = order.length; i < 3; i++) openDoc(`fill-doc-${i}`, `# Fill ${i}\n`, `C:\\Panes\\fill-doc-${i}.md`);
  showDoc(order[0]);
  await settle(() => order.every((id) => zb.docs.has(id)) && !!zb.docs.get(order[0])?.host.classList.contains('is-active'));
  await move(order[1], paneIds()[0], 'right');
  const wide = tree() as PaneNode & { type: 'split' };
  ui.tabs.setSizes(wide.id, [0.85, 0.15]);
  await shellCall('paneSizes', { splitId: wide.id, sizes: [0.85, 0.15] });
  zb.panes.render();
  await settle();
  fills('two panes, 85 to 15');
  for (const id of [...panesOf(tree())[1].tabIds]) await shellCall('closeTab', { tabId: id });
  await settle(() => paneIds().length === 1);
  check(paneIds().length === 1, 'closing the last tab of the narrow pane leaves one pane');
  fills('one pane after the uneven split closed');
  const laidOut = () => fakePanesCollapsed === !!q('.zb-panes.is-collapsed');
  frame.style.width = '760px';
  frame.style.flex = 'none';
  await settle(laidOut);
  fills('a smaller window');
  frame.style.cssText = savedFrame;
  await settle(laidOut);
  fills('the window back at full size, as after maximize');
  // Collapsed and back: a narrow window, then room again.
  await move(order[0], paneIds()[0], 'right');
  ui.tabs.setSizes((tree() as PaneNode & { id: string }).id, [0.2, 0.8]);
  zb.panes.render();
  frame.style.width = '600px';
  frame.style.flex = 'none';
  await settle(() => collapsed(true));
  fills('a narrow window with the active pane only');
  frame.style.cssText = savedFrame;
  await settle(() => collapsed(false));
  fills('two panes again after the narrow window');
  resetFakePanes();
  await settle(() => paneIds().length === 1);
  fills('one pane after One pane');
  for (const id of order.filter((x) => x.startsWith('fill-doc-'))) closeDoc(id);
  await settle(() => ![...zb.docs.keys()].some((x) => x.startsWith('fill-doc-')));
  return out;
}
