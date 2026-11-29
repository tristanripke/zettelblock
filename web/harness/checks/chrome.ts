// The chromeCheck group of the test page: npm run harness -- --only chromeCheck.
import { t } from '../../src/i18n';
import { MAC, PRESET, SHELL_KIND, TAURI } from '../env';
import { $, frames } from '../kit';
import { active, captionRects, closedTabs, fakeWindow, order, setWindowNote, tabModes, windowNote } from '../shell/state';
import { settle } from '../shell/tabs';
import { send } from '../shell/transport';
import { sendWindowState } from '../shell/window';

/**
 * The chrome row (19.2 and 19.3) against the fake Shell: the layout of the current platform
 * preset, then the tab actions, the keys, the window buttons, and the drag area.
 */
export async function chromeCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel);
  const tabEls = () => [...document.querySelectorAll<HTMLElement>('.zb-tab')];
  const activeTab = () => q('.zb-tab.is-active')?.dataset.tab;
  const key = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  if (!TAURI) {
    check(!q('.zb-chrome'), `${SHELL_KIND}: no chrome row (the Shell draws its own strip)`);
    $('shell-test').textContent = out.join('\n');
    return out;
  }
  check(!!q('.zb-chrome') && q('.zb-chrome')!.getBoundingClientRect().height === 40, 'the chrome row shows, 40 px high');

  // Layout of the preset (19.2, 19.3).
  const controls = [...document.querySelectorAll<HTMLElement>('.zb-control')].map((b) => b.dataset.control);
  const side = q('.zb-controls')?.classList.contains('zb-controls-left') ? 'left' : q('.zb-controls') ? 'right' : 'none';
  const leaf = !!q('.zb-leaf');
  switch (PRESET.id) {
    case 'windows':
      check(controls.join() === 'minimize,maximize,close' && side === 'right' && !!q('.zb-controls-windows'), 'Windows: minimize, maximize, close on the right');
      check(leaf, 'Windows: the leaf shows by default');
      break;
    case 'macos':
      check(controls.length === 0 && (q('.zb-inset')?.getBoundingClientRect().width ?? 0) === 78, 'macOS: no buttons, 78 px room for the traffic lights');
      check(!leaf, 'macOS: never the leaf');
      sendWindowState({ fullscreen: true, insetLeft: 0 });
      await settle();
      check(!q('.zb-inset'), 'macOS: completed full screen releases the native-control gap');
      sendWindowState({ fullscreen: true, insetLeft: 78 });
      await settle();
      check((q('.zb-inset')?.getBoundingClientRect().width ?? 0) === 78, 'macOS: exit reserves the native-control gap before the full-screen flag clears');
      sendWindowState({ fullscreen: false, insetLeft: 78 });
      await settle();
      break;
    case 'linux-yaru':
      check(controls.join() === 'minimize,maximize,close' && side === 'right' && !!q('.zb-controls-yaru'), 'Linux yaru: round buttons on the right');
      check(!leaf, 'Linux yaru: no leaf by default');
      break;
    case 'linux-breeze':
      check(!!q('.zb-controls-breeze') && leaf, 'Linux breeze: breeze buttons and the leaf');
      break;
    case 'linux-neutral':
      check(controls.join() === 'close,minimize,maximize' && side === 'left', 'Linux neutral: close, minimize, maximize on the left');
      check(!q<HTMLElement>('.zb-edges')!.hidden, 'Linux neutral: resize zones at the window edges (edgeResize)');
      {
        // A mouse press on an edge zone hands the resize to the system on mousedown, with that edge, and its default
        // goes. Each press starts it, also right after another. A pointerdown of the mouse starts nothing.
        const sent: string[] = [];
        let prevented = true;
        for (const zone of [...document.querySelectorAll<HTMLElement>('.zb-edge')]) {
          const edge = [...zone.classList].find((c) => c.startsWith('zb-edge-'))!.slice('zb-edge-'.length);
          for (let i = 0; i < 2; i++) {
            setWindowNote('');
            const e = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 1 });
            zone.dispatchEvent(e);
            prevented = e.defaultPrevented && prevented;
            await settle(() => windowNote === `startResize ${edge}`);
            if (windowNote !== `startResize ${edge}`) sent.push(`${edge}: ${windowNote || 'nothing'}`);
          }
        }
        const edges = document.querySelectorAll('.zb-edge').length;
        check(edges === 8 && sent.length === 0 && prevented, `Linux neutral: two mouse presses in a row on each of the ${edges} edge zones each send startResize with that edge, and each press's default goes (prevented ${prevented}${sent.length ? `, wrong: ${sent.join('; ')}` : ''})`);
        setWindowNote('');
        q('.zb-edge-se')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
        await frames(3);
        check(windowNote === '', `Linux neutral: a pointerdown of the mouse on an edge zone sends nothing (${windowNote || 'nothing'})`);
      }
      break;
    case 'linux-system':
      check(controls.length === 0 && !leaf && q('.zb-drag')?.dataset.drag === 'false', 'Linux system title bar: no buttons, no leaf, no drag area');
      break;
  }

  // Snap layouts (18.3.8): on Windows the page tells the Shell where the maximize button is.
  await settle(() => PRESET.platform !== 'windows' || !q('.zb-control-maximize') || captionRects.length > 0);
  const maxButton = q('.zb-control-maximize');
  if (PRESET.platform === 'windows' && maxButton) {
    const r = maxButton.getBoundingClientRect();
    const last = captionRects[captionRects.length - 1];
    check(
      !!last && Math.abs(last.x - r.left) < 0.5 && Math.abs(last.y - r.top) < 0.5 && Math.abs(last.width - r.width) < 0.5 && Math.abs(last.height - r.height) < 0.5,
      `captionRect gives the maximize button in page px (${last ? `${last.x}, ${last.y}, ${last.width} x ${last.height}` : 'none'})`,
    );
    const sent = captionRects.length;
    sendWindowState({ focused: false });
    // The page has taken the new window state and drawn it.
    await settle();
    check(captionRects.length === sent, 'a redraw with the same place sends no new captionRect');
    // A narrower window moves the button: widen the harness pane, so the chrome row gets narrower.
    const panel = document.getElementById('panel');
    if (panel) {
      panel.style.width = `${panel.getBoundingClientRect().width + 60}px`;
      // The background test pane draws no frames, so its ResizeObserver waits: a resize event stands in.
      window.dispatchEvent(new Event('resize'));
      await settle(() => captionRects.length > sent);
      const moved = captionRects[captionRects.length - 1];
      const now = q('.zb-control-maximize')!.getBoundingClientRect();
      check(!!moved && captionRects.length > sent && Math.abs(moved.x - now.left) < 0.5, `a resize sends the new place (x ${moved?.x})`);
      panel.style.width = '';
      await settle();
    }
    sendWindowState({ focused: true });
    send({ type: 'captionHover', button: 'maximize', hover: true, pressed: false });
    await settle(() => !!q('.zb-control-maximize.is-hover'));
    const hovered = q('.zb-control-maximize');
    const hoverBg = hovered ? getComputedStyle(hovered).backgroundColor : '';
    check(!!hovered?.classList.contains('is-hover') && hoverBg !== 'rgba(0, 0, 0, 0)', 'captionHover shows the hover look of the maximize button');
    send({ type: 'captionHover', button: 'maximize', hover: true, pressed: true });
    await settle(() => !!q('.zb-control-maximize.is-pressed'));
    check(!!q('.zb-control-maximize.is-pressed'), 'captionHover with pressed shows the pressed look');
    send({ type: 'captionHover', button: 'maximize', hover: false, pressed: false });
    await settle(() => !q('.zb-control-maximize.is-hover') && !q('.zb-control-maximize.is-pressed'));
    check(!q('.zb-control-maximize.is-hover') && !q('.zb-control-maximize.is-pressed'), 'the look goes when the pointer leaves');
  } else {
    check(captionRects.every((rect) => rect === null), `${PRESET.label}: no captionRect (snap layouts are Windows only)`);
  }

  // The cog stays square and round at 100, 125, and 150 % zoom.
  const cog = q('.zb-cog');
  const cogSvg = cog?.querySelector('svg');
  const shape = cogSvg?.querySelector('path')?.getBBox();
  const sizes: string[] = [];
  let square = !!cog && !!cogSvg;
  for (const zoom of ['1', '1.25', '1.5']) {
    document.documentElement.style.setProperty('zoom', zoom);
    const b = cog!.getBoundingClientRect();
    const s = cogSvg!.getBoundingClientRect();
    square &&= Math.abs(b.width - b.height) < 0.5 && Math.abs(s.width - s.height) < 0.5;
    sizes.push(`${zoom}: ${s.width.toFixed(1)} x ${s.height.toFixed(1)}`);
  }
  document.documentElement.style.removeProperty('zoom');
  check(square, `the cog box is square at each zoom (${sizes.join(', ')})`);
  check(
    !!shape && Math.abs(shape.width - shape.height) < 0.05 && Math.abs(shape.x + shape.width / 2 - 8) < 0.05 && Math.abs(shape.y + shape.height / 2 - 8) < 0.05,
    `the cog shape is as wide as high and centered (${shape ? `${shape.width.toFixed(2)} x ${shape.height.toFixed(2)}` : 'none'})`,
  );

  // Tabs.
  const first = tabEls()[0]?.dataset.tab;
  const second = tabEls()[1]?.dataset.tab;
  if (first && second) {
    const target = activeTab() === first ? second : first;
    const el = q(`.zb-tab[data-tab="${target}"]`)!;
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 10, pointerId: 7 }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: 10, pointerId: 7 }));
    await settle(() => active === target && activeTab() === target);
    check(active === target && activeTab() === target, 'a click activates the tab (tabOrder, then show and tabState)');
  }
  const tabBefore = activeTab();
  key({ key: 'Tab', code: 'Tab', ctrlKey: true });
  // The switch goes through the Shell: wait for its result.
  await settle(() => activeTab() !== tabBefore && active === activeTab());
  check(activeTab() !== undefined && active === activeTab(), 'Ctrl+Tab moves to the next tab in the web order');
  // The tab digits are Ctrl+1 to Ctrl+9, on macOS Cmd+1 to Cmd+9 (18.3.8).
  const digitMod = MAC ? { metaKey: true } : { ctrlKey: true };
  const modName = MAC ? 'Cmd' : 'Ctrl';
  // The switch goes through the Shell: each step waits for its result.
  key({ key: '9', code: 'Digit9', ...digitMod });
  await settle(() => activeTab() === tabEls()[tabEls().length - 1]?.dataset.tab);
  check(activeTab() === tabEls()[tabEls().length - 1]?.dataset.tab, `${modName}+9 goes to the last tab`);
  key({ key: '1', code: 'Digit1', ...digitMod });
  await settle(() => activeTab() === tabEls()[0]?.dataset.tab);
  check(activeTab() === tabEls()[0]?.dataset.tab, `${modName}+1 goes to the first tab`);

  // Drag the first tab to the end.
  const before = tabEls().map((t) => t.dataset.tab);
  const dragged = before[0]!;
  const drag = q(`.zb-tab[data-tab="${dragged}"]`)!;
  const list = q('.zb-tabs')!;
  const lastRect = tabEls()[tabEls().length - 1].getBoundingClientRect();
  const start = drag.getBoundingClientRect().left + 20;
  const midY = drag.getBoundingClientRect().top + 15;
  drag.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: start, clientY: midY, pointerId: 9 }));
  for (const x of [start + 3, start + 30, lastRect.right - 4]) list.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: midY, pointerId: 9 }));
  list.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: lastRect.right - 4, clientY: midY, pointerId: 9 }));
  await settle(() => tabEls().at(-1)?.dataset.tab === dragged && order.at(-1) === dragged);
  const after = tabEls().map((t) => t.dataset.tab);
  check(after[after.length - 1] === dragged && order[order.length - 1] === dragged, 'a drag reorders the tabs and the Shell takes the order');

  // + makes a new sheet, and its close button closes it.
  const count = tabEls().length;
  q<HTMLButtonElement>('.zb-new')!.click();
  await settle(() => tabEls().length === count + 1 && activeTab()?.startsWith('untitled-') === true);
  check(tabEls().length === count + 1 && activeTab()?.startsWith('untitled-') === true, 'the + button makes a new sheet');
  const untitled = activeTab()!;
  q<HTMLButtonElement>(`.zb-tab[data-tab="${untitled}"] .zb-close`)!.click();
  await settle(() => !tabEls().some((t) => t.dataset.tab === untitled) && !order.includes(untitled));
  check(!tabEls().some((t) => t.dataset.tab === untitled) && !order.includes(untitled), 'the close button closes the tab');

  // Rename: an error first, then a good name. Esc cancels.
  const renameId = tabEls().find((t) => t.dataset.tab === 'notes')?.dataset.tab ?? tabEls()[0].dataset.tab!;
  q(`.zb-tab[data-tab="${renameId}"] .zb-tab-title`)!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  await settle(() => !!q('.zb-rename'));
  let input = q<HTMLInputElement>('.zb-rename');
  check(!!input && input.selectionEnd === input.value.lastIndexOf('.'), 'a double-click opens the rename box with the name selected');
  input!.value = 'bad/name.md';
  input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  // The Shell refused the name, and its error shows.
  await settle(() => !!q('.zb-rename-error')?.textContent);
  check(/file name/.test(q('.zb-rename-error')?.textContent ?? ''), 'a bad name shows the error of the Shell under the tab');
  // The error is on screen, not only in the page: below its tab, and the element at its center is the error itself.
  const errorBox = q('.zb-rename-error')?.getBoundingClientRect();
  const tabBox = q(`.zb-tab[data-tab="${renameId}"]`)?.getBoundingClientRect();
  const atCenter = errorBox ? document.elementFromPoint(errorBox.left + errorBox.width / 2, errorBox.top + errorBox.height / 2) : null;
  check(
    !!errorBox && !!tabBox && errorBox.height > 0 && errorBox.top >= tabBox.bottom - 0.5 && errorBox.left < tabBox.right && errorBox.right > tabBox.left && !!atCenter?.closest('.zb-rename-error'),
    `the error shows below its tab and nothing covers or clips it (the element at its center: ${atCenter ? atCenter.className || atCenter.tagName : 'none'})`,
  );
  q(`.zb-tab[data-tab="${renameId}"] .zb-tab-title`)!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  await settle(() => !!q('.zb-rename'));
  input = q<HTMLInputElement>('.zb-rename');
  input!.value = 'renamed-notes.md';
  input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settle(() => q(`.zb-tab[data-tab="${renameId}"] .zb-tab-title`)?.textContent === 'renamed-notes.md');
  check(q(`.zb-tab[data-tab="${renameId}"] .zb-tab-title`)?.textContent === 'renamed-notes.md', 'Enter renames the file (the title follows tabState)');

  // The tab menu: View as plain.
  const menuTab = q(`.zb-tab[data-tab="${renameId}"]`)!;
  const r = menuTab.getBoundingClientRect();
  menuTab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.bottom }));
  await settle(() => !!q('.zb-menu-item'));
  const labels = [...document.querySelectorAll('.zb-menu-item')].map((b) => b.textContent?.replace(String.fromCodePoint(0x2713), '').trim());
  check(labels.includes('Rename') && labels.includes('Plain text') && labels.includes('Copy path') && labels.includes('Close other tabs')
        && labels.some((l) => /Reveal in Explorer|Show in Finder|Show in folder/.test(l ?? '')), 'the tab menu has Rename, View as, Reveal, Copy path, Close, Close other tabs');
  check(labels.some((l) => l?.startsWith('Reopen closed tab')), 'the tab menu has Reopen closed tab');
  [...document.querySelectorAll<HTMLButtonElement>('.zb-menu-item')].find((b) => b.textContent?.includes('Plain text'))?.click();
  await settle(() => tabModes.get(renameId)?.mode === 'plain' && !q('.zb-menu'));
  check(tabModes.get(renameId)?.mode === 'plain' && !q('.zb-menu'), 'View as Plain text switches the mode and closes the menu');

  // The title bar menu.
  const barArea = q('.zb-drag');
  if (barArea) {
    const dr = barArea.getBoundingClientRect();
    barArea.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: dr.left + 20, clientY: dr.top + 10 }));
    await settle(() => !!q('.zb-menu-item .zb-menu-label'));
    const barLabels = [...document.querySelectorAll('.zb-menu-item .zb-menu-label')].map((l) => l.textContent);
    const systemBar = fakeWindow.titleBar === 'system';
    const expected = systemBar
      ? 'New sheet,Reopen closed tab'
      : `New sheet,Reopen closed tab,Minimize,${MAC ? 'Zoom' : fakeWindow.maximized ? 'Restore' : 'Maximize'},Close window`;
    check(barLabels.join() === expected, `a right-click on the empty title bar shows our menu: ${barLabels.join(', ')}`);
    const before = order.length;
    const hadClosed = closedTabs.length > 0;
    [...document.querySelectorAll<HTMLButtonElement>('.zb-menu-item')].find((b) => b.textContent?.startsWith('Reopen closed tab'))?.click();
    // With a closed tab, it is open again. Without one, the click has gone through and nothing changed.
    await settle(() => !hadClosed || order.length === before + 1);
    check(hadClosed ? order.length === before + 1 : order.length === before, `Reopen closed tab in the title bar menu reopens the last closed tab (${before} to ${order.length} tabs)`);
  }

  // Window buttons and the drag area.
  if (q('.zb-control-maximize')) {
    q<HTMLButtonElement>('.zb-control-maximize')!.click();
    await settle(() => fakeWindow.maximized === true && q('.zb-control-maximize')?.getAttribute('aria-label') === 'Restore');
    check(fakeWindow.maximized === true && q('.zb-control-maximize')?.getAttribute('aria-label') === 'Restore', 'maximize sends windowCommand, and the button turns into Restore');
    q<HTMLButtonElement>('.zb-control-maximize')!.click();
    await settle(() => fakeWindow.maximized === false);
    check(fakeWindow.maximized === false, 'restore sends windowCommand restore');
  }
  const dragArea = q('.zb-drag');
  if (dragArea?.dataset.drag === 'true') {
    // A mouse press: the window move starts on mousedown, and the press's default goes (no text selected, no focus
    // moved). Each press starts it, also right after another.
    const press = (el: Element) => {
      setWindowNote('');
      const e = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 1 });
      el.dispatchEvent(e);
      return e;
    };
    const starts: string[] = [];
    let prevented = true;
    for (let i = 0; i < 2; i++) {
      prevented = press(dragArea).defaultPrevented && prevented;
      await settle(() => windowNote === 'startDrag');
      starts.push(windowNote || 'nothing');
    }
    check(starts.join() === 'startDrag,startDrag' && prevented, `two mouse presses in a row on the drag area each send startDrag, and each press's default goes (${starts.join(', ')}, prevented ${prevented})`);
    // A pointerdown of the mouse starts nothing: the mousedown of the same press does.
    setWindowNote('');
    dragArea.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
    await frames(3);
    check(windowNote === '', `a pointerdown of the mouse on the drag area sends nothing (${windowNote || 'nothing'})`);
    dragArea.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await settle(() => fakeWindow.doubleClick !== 'maximize' || fakeWindow.maximized === true);
    check(fakeWindow.maximized === (fakeWindow.doubleClick === 'maximize') || fakeWindow.doubleClick !== 'maximize', 'a double-click on the drag area follows windowState.doubleClick');
    if (fakeWindow.maximized) sendWindowState({ maximized: false });
    // The logo acts like the drag area.
    const logo = q('.zb-leaf');
    if (logo) {
      const logoPress = press(logo);
      await settle(() => windowNote === 'startDrag');
      check(windowNote === 'startDrag' && logoPress.defaultPrevented && logo.dataset.drag === 'true', 'a mouse press on the logo sends startDrag, like the drag area');
      logo.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
      await settle(() => !!document.querySelector('.zb-menu'));
      check(!!document.querySelector('.zb-menu') && /New sheet/.test(document.querySelector('.zb-menu')?.textContent ?? ''), 'a right-click on the logo opens the title bar menu');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settle(() => !document.querySelector('.zb-menu'));
    }
  }
  $('shell-test').textContent = out.join('\n');
  return out;
}
