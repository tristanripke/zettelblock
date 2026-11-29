// The formatCheck group of the test page: npm run harness -- --only formatCheck.
import { EditorView } from '@codemirror/view';
import { EMBED, MAC, samplePath } from '../env';
import { $ } from '../kit';
import { order } from '../shell/state';
import { openDoc, settle, setViewMode, showDoc, view } from '../shell/tabs';

/**
 * Formatting (5.2): the format keys, a Format menu, a toolbar near a selection, and a link popup near the text.
 * Every chord as a key event, the toggle rule, a mixed selection,
 * one undo step, nothing in a plain text view, the toolbar and its setting, the link popup, and the menu.
 */
export async function formatCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | null; shellCall(m: string, p: unknown): Promise<unknown> } }).zettelblock;
  const done = () => {
    if (!EMBED) $('shell-test').textContent = out.join('\n');
    return out;
  };
  if (!order.includes('fmt')) openDoc('fmt', 'say hello now\n', samplePath('format.md'));
  showDoc('fmt');
  const host = () => document.querySelector<HTMLElement>('.zb-view[data-doc-id="fmt"]');
  await settle(() => !!zb.active()?.view.dom.closest('.zb-view[data-doc-id="fmt"]'));
  const view = zb.active()?.view;
  if (!view) {
    check(false, 'the format tab shows');
    return done();
  }
  const set = (text: string, from: number, to = from) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: from, head: to } });
  const text = () => view.state.doc.toString();
  const mod = MAC ? { metaKey: true } : { ctrlKey: true };
  const press = (key: string, code: string, extra: KeyboardEventInit = {}) =>
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...mod, ...extra }));
  view.focus();

  // Every chord: [action, key, code, extra modifiers, start text, selection, expected text].
  const alt = { altKey: true };
  const shift = { shiftKey: true };
  const cases: [string, string, string, KeyboardEventInit, string, [number, number], string][] = [
    ['bold', 'b', 'KeyB', {}, 'say hello now\n', [4, 9], 'say **hello** now\n'],
    ['italic', 'i', 'KeyI', {}, 'say hello now\n', [4, 9], 'say *hello* now\n'],
    ['strikethrough', 'X', 'KeyX', shift, 'say hello now\n', [4, 9], 'say ~~hello~~ now\n'],
    ['highlight', 'H', 'KeyH', shift, 'say hello now\n', [4, 9], 'say ==hello== now\n'],
    ['inline code', 'e', 'KeyE', {}, 'say hello now\n', [4, 9], 'say `hello` now\n'],
    // Ctrl+Shift+1 to 6. On macOS Cmd+Option, because Cmd+Shift+3 to 6 take screenshots.
    // With Shift a US layout reports the shifted character ("!" for 1), and the chord uses the key position.
    ['heading 1', MAC ? '1' : '!', 'Digit1', MAC ? alt : shift, 'Title\n', [0, 0], '# Title\n'],
    ['heading 2', MAC ? '2' : '@', 'Digit2', MAC ? alt : shift, 'Title\n', [0, 0], '## Title\n'],
    ['heading 3', MAC ? '3' : '#', 'Digit3', MAC ? alt : shift, 'Title\n', [0, 0], '### Title\n'],
    ['heading 4', MAC ? '4' : '$', 'Digit4', MAC ? alt : shift, 'Title\n', [0, 0], '#### Title\n'],
    ['heading 5', MAC ? '5' : '%', 'Digit5', MAC ? alt : shift, 'Title\n', [0, 0], '##### Title\n'],
    ['heading 6', MAC ? '6' : '^', 'Digit6', MAC ? alt : shift, 'Title\n', [0, 0], '###### Title\n'],
    ['normal text', MAC ? '0' : ')', 'Digit0', MAC ? alt : shift, '## Title\n', [3, 3], 'Title\n'],
    ['bullet list', '*', 'Digit8', shift, 'one\ntwo\n', [0, 7], '- one\n- two\n'],
    ['numbered list', '&', 'Digit7', shift, 'one\ntwo\n', [0, 7], '1. one\n2. two\n'],
    ['task list', '(', 'Digit9', shift, 'one\n', [0, 0], '- [ ] one\n'],
    ['quote', '>', 'Period', shift, 'one\n', [0, 0], '> one\n'],
  ];
  for (const [name, key, code, extra, start, [a, b], want] of cases) {
    set(start, a, b);
    press(key, code, extra);
    await settle(() => text() !== start);
    check(text() === want, `${name}: ${JSON.stringify(start)} becomes ${JSON.stringify(text())}`);
  }
  // AltGr on a German layout comes as Ctrl+Alt with the character ("²" for 2). It is no heading chord any more.
  if (!MAC) {
    set('Title\n', 0, 0);
    const altGr = new KeyboardEvent('keydown', { key: '²', code: 'Digit2', ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(altGr);
    // The page has handled the key.
    await settle();
    check(text() === 'Title\n' && !altGr.defaultPrevented, 'AltGr+2 on a German layout (Ctrl+Alt, "²") makes no heading and stays free for the character');
  }

  // The toggle rule: a second press removes the format, and a mixed selection gets it on all of it.
  set('say hello now\n', 4, 9);
  press('b', 'KeyB');
  press('b', 'KeyB');
  // The page has handled both keys.
  await settle();
  check(text() === 'say hello now\n', 'Ctrl+B twice gives the plain text back');
  set('one **two** three\n', 0, 17);
  press('b', 'KeyB');
  await settle(() => text() !== 'one **two** three\n');
  check(text() === '**one two three**\n', `a mixed selection becomes bold as a whole: ${JSON.stringify(text())}`);
  set('say hello now\n', 6, 6);
  press('i', 'KeyI');
  await settle(() => text() !== 'say hello now\n');
  check(text() === 'say *hello* now\n', 'without a selection, the word at the cursor');

  // One change: Ctrl+Z takes it back at once.
  set('say hello now\n', 4, 9);
  await settle();
  press('b', 'KeyB');
  await settle(() => text() !== 'say hello now\n');
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', bubbles: true, cancelable: true, ...(/Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true }) }));
  await settle(() => text() !== 'say **hello** now\n');
  check(text() === 'say hello now\n', 'one Ctrl+Z takes the format back');

  // A plain text view: the actions do nothing.
  setViewMode('plain', 'fmt');
  await settle(() => host()?.dataset.mode === 'plain');
  const plainView = zb.active()?.view;
  plainView?.dispatch({ selection: { anchor: 4, head: 9 } });
  plainView?.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', bubbles: true, cancelable: true, ...mod }));
  // The page has handled the key.
  await settle();
  check(plainView?.state.doc.toString() === 'say hello now\n', 'in a plain text view, Ctrl+B does nothing');
  setViewMode('markdown', 'fmt');
  await settle(() => host()?.dataset.mode === 'markdown');
  const v = zb.active()!.view;
  v.focus();
  // CodeMirror's hasFocus needs the window focus too, and a hidden test pane has none.
  const textFocused = () => v.hasFocus || document.activeElement === v.contentDOM;

  // The toolbar near a selection.
  v.dispatch({ selection: { anchor: 4, head: 9 } });
  await settle();
  // The toolbar moves in the measure phase of CodeMirror. A layout read runs a waiting measure also in a pane without frames.
  v.coordsAtPos(0);
  const bar = () => document.querySelector<HTMLElement>('.zb-formatbar');
  const shown = !!bar() && bar()!.hidden !== true;
  check(shown || !textFocused(), `the toolbar shows near a selection${textFocused() ? '' : ' (skipped: the text has no focus)'}`);
  if (shown) {
    const r = bar()!.getBoundingClientRect();
    const sel = v.coordsAtPos(4)!;
    const above = r.bottom <= sel.top && sel.top - r.bottom < 20;
    const below = r.top >= sel.bottom && r.top - sel.bottom < 20;
    check(
      (above || below) && Math.abs(r.left - Math.max(4, sel.left)) < 2,
      `the toolbar sits next to the selection (bar ${Math.round(r.left)}, ${Math.round(r.top)}; text ${Math.round(sel.left)}, ${Math.round(sel.top)})`,
    );
    const named = [...bar()!.querySelectorAll<HTMLButtonElement>('button')].filter((b) => !b.hidden).map((b) => b.getAttribute('aria-label')).join();
    check(
      named === 'Bold,Italic,Strikethrough,Highlight,Inline code,Link,Clear formatting,Text style,Bullet list,Numbered list,Task list,Quote' && bar()!.getAttribute('role') === 'toolbar',
      `the toolbar has named buttons in a toolbar role (${named})`,
    );
    bar()!.querySelector<HTMLButtonElement>('[data-fk="format:bold"]')!.click();
    await settle(() => v.state.doc.toString() !== 'say hello now\n');
    check(v.state.doc.toString() === 'say **hello** now\n', 'the toolbar button applies bold');
    v.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', code: 'F10', altKey: true, bubbles: true, cancelable: true }));
    await settle(() => !!document.activeElement?.closest('.zb-formatbar'));
    check(document.activeElement?.getAttribute('data-fk') === 'format:bold', 'Alt+F10 moves the focus to the toolbar');
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle(() => !document.activeElement?.closest('.zb-formatbar'));
    check(textFocused(), 'Esc in the toolbar gives the focus back to the text');
  }
  await zb.shellCall('updateSettings', { formatToolbar: false });
  v.dispatch({ selection: { anchor: 6, head: 11 } });
  // The page has the new setting and has placed the bar for the selection.
  await settle();
  v.coordsAtPos(0);
  check(!bar() || bar()!.hidden === true, 'with the setting off, no toolbar shows');
  await zb.shellCall('updateSettings', { formatToolbar: true });

  // The link popup: a new link, then the popup of an existing link with Remove.
  set('see here now\n', 4, 8);
  v.focus();
  press('k', 'KeyK');
  const pop = () => document.querySelector<HTMLElement>('.zb-linkpop');
  await settle(() => !!pop());
  const url = document.querySelector<HTMLInputElement>('[data-fk="link:url"]');
  check(!!pop() && document.activeElement === url && document.querySelector<HTMLInputElement>('[data-fk="link:text"]')?.value === 'here', 'Ctrl+K opens the link popup with the selected text and the focus on the address');
  if (pop()) {
    const p = pop()!.getBoundingClientRect();
    const s = v.coordsAtPos(4)!;
    const e = v.coordsAtPos(8)!;
    const near = (p.top >= e.bottom && p.top - e.bottom < 20) || (p.bottom <= s.top && s.top - p.bottom < 20);
    check(near && p.left >= 0 && p.right <= innerWidth && p.bottom <= innerHeight, `the link popup opens next to the text and inside the window (${Math.round(p.left)}, ${Math.round(p.top)})`);
  }
  if (url) {
    url.value = 'notes.md#intro';
    url.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle(() => !pop());
  }
  check(text() === 'see [here](notes.md#intro) now\n' && !pop() && textFocused(), `Enter makes the link and gives the focus back: ${JSON.stringify(text())}`);
  v.dispatch({ selection: { anchor: 6 } });
  press('k', 'KeyK');
  await settle(() => !!pop());
  check(!!pop() && /notes\.md#intro/.test(pop()!.textContent ?? '') && !!document.querySelector('[data-fk="link:remove"]'), 'on a link, the popup shows the address with Open, Edit and Remove');
  const linked = text();
  document.querySelector<HTMLButtonElement>('[data-fk="link:remove"]')?.click();
  await settle(() => text() !== linked);
  check(text() === 'see here now\n', 'Remove keeps the text of the link');
  press('k', 'KeyK');
  await settle(() => !!pop());
  document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settle(() => !pop());
  check(!pop() && textFocused() && text() === 'see here now\n', 'Esc closes the popup, changes nothing, and gives the focus back');

  // The Format submenu of the editor menu.
  const c = v.coordsAtPos(2)!;
  v.contentDOM.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: c.left, clientY: c.top + 4 }));
  await settle(() => !!document.querySelector('.zb-menu-item.has-submenu[data-submenu="Format"]'));
  const formatItem = document.querySelector<HTMLButtonElement>('.zb-menu-item.has-submenu[data-submenu="Format"]');
  formatItem?.click();
  await settle(() => !!document.querySelector('.zb-submenu .zb-menu-item'));
  const subItems = [...document.querySelectorAll<HTMLElement>('.zb-submenu .zb-menu-item')];
  const boldHint = subItems.find((b) => b.textContent?.startsWith('Bold'))?.querySelector('.zb-menu-hint')?.textContent;
  check(!!formatItem && subItems.length === 17 && boldHint === (MAC ? 'Cmd+B' : 'Ctrl+B'), `the editor menu has a Format submenu with 17 actions and their chords (${subItems.length}, Bold ${boldHint})`);
  document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
  await settle(() => !document.querySelector('.zb-submenu'));
  check(!document.querySelector('.zb-submenu') && document.activeElement === formatItem, 'Left arrow closes the submenu and keeps the focus on Format');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settle(() => !document.querySelector('.zb-menu'));
  return done();
}
