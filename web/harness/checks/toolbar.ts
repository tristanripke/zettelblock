// The toolbarCheck group of the test page: npm run harness -- --only toolbarCheck.
import { EditorView } from '@codemirror/view';
import { MAC } from '../env';
import { $ } from '../kit';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';

/**
 * The format toolbar: the two
 * groups with a divider, one size and one icon size, the "on" state, tooltips with the chord, Clear
 * formatting, the text style menu, the block buttons, the More menu on a narrow room, the placement
 * above (and below near the top), and the arrow keys.
 */
export async function toolbarCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined; formatBar: { visible: boolean; maxWidth: number | null; sync(v: EditorView): void } } }).zettelblock;
  const filler = Array.from({ length: 60 }, (_, i) => `Filler line ${i + 1}.`).join('\n\n');
  openDoc('toolbar-check', `# Title\n\nsay **bold** and *it* ~~st~~ here\n\n- one\n- two\n\nplain words to format\n\n${filler}\n\ndeep words at the top\n\n${filler}\n`, null, 'markdown');
  showDoc('toolbar-check');
  const host = () => document.querySelector<HTMLElement>('.zb-view[data-doc-id="toolbar-check"]');
  await settle(() => !!zb.active()?.view.dom.closest('.zb-view[data-doc-id="toolbar-check"]'));
  const v = zb.active()!.view;
  const text = () => v.state.doc.toString();
  const select = async (from: number, to: number) => {
    v.focus();
    v.dispatch({ selection: { anchor: from, head: to } });
    // The bar places itself in the measure phase of the editor.
    await settle();
    v.coordsAtPos(0);
  };
  const bar = () => document.querySelector<HTMLElement>('.zb-formatbar');
  const btn = (id: string) => bar()?.querySelector<HTMLButtonElement>(`[data-fk="format:${id}"]`) ?? null;
  const pressed = (id: string) => btn(id)?.getAttribute('aria-pressed') === 'true';
  const labels = () => [...document.querySelectorAll('.zb-menu .zb-menu-label')].map((l) => l.textContent ?? '');
  try {
    const at = (s: string) => text().indexOf(s);
    await select(at('bold'), at('bold') + 4);
    check(zb.formatBar.visible, 'the toolbar shows for a selection');

    // One visual system.
    const shown = [...(bar()?.querySelectorAll<HTMLButtonElement>('button') ?? [])].filter((b) => !b.hidden);
    const sizes = new Set(shown.filter((b) => b.dataset.fk !== 'format:heading').map((b) => `${Math.round(b.getBoundingClientRect().width)}x${Math.round(b.getBoundingClientRect().height)}`));
    const icons = new Set(shown.flatMap((b) => [...b.querySelectorAll<SVGElement>('.zb-fb-icon')]).map((i) => `${Math.round(i.getBoundingClientRect().width)}x${Math.round(i.getBoundingClientRect().height)}`));
    check(sizes.size === 1 && icons.size === 1, `every button has one size and every icon one size (${[...sizes].join(', ')}; icons ${[...icons].join(', ')})`);
    check(shown.every((b) => b.querySelector('svg') && !b.textContent?.trim().match(/[A-Za-z]{2,}/)), 'every button shows an icon, also Link (no text label)');
    const divider = bar()?.querySelector<HTMLElement>('.zb-fb-divider');
    const kids = [...(bar()?.children ?? [])];
    check(!!divider && !divider.hidden && kids.indexOf(divider) === kids.indexOf(btn('clear')!) + 1, 'a divider sits between the inline group and the block group');

    // Tooltips and the "on" state.
    check(btn('bold')?.title === 'Bold, Ctrl+B' || (MAC && btn('bold')?.title === 'Bold, Cmd+B'), `a tooltip names the action and its chord ("${btn('bold')?.title}")`);
    // On means: all of the selection has the format, the same test as the toggle rule (a press removes it).
    check(pressed('bold'), 'Bold is on for bold text selected inside its marks');
    await select(at('**bold**'), at('**bold**') + 8);
    check(pressed('bold') && !pressed('italic'), 'Bold is on when all of the selection is bold, Italic is off');
    const onBg = getComputedStyle(btn('bold')!).backgroundColor;
    const offBg = getComputedStyle(btn('italic')!).backgroundColor;
    check(onBg !== offBg, `the on state has its own look (${onBg} against ${offBg})`);
    await select(at('say'), at('bold') + 4);
    check(!pressed('bold'), 'Bold is off for a selection that is only partly bold');
    await select(at('- one'), at('- two') + 5);
    check(pressed('bulletList') && !pressed('numberedList'), 'Bullet list is on for two bullet lines');

    // Clear formatting: all inline formats of the selection go, as one undo step.
    const line = at('say **bold**');
    const lineEnd = line + 'say **bold** and *it* ~~st~~ here'.length;
    await select(line, lineEnd);
    btn('clear')?.click();
    await settle(() => text().includes('say bold and it st here'));
    check(text().includes('say bold and it st here'), 'Clear formatting removes bold, italic and strikethrough from the selection');
    v.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', bubbles: true, cancelable: true, ...(/Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true }) }));
    await settle(() => text().includes('say **bold** and *it* ~~st~~ here'));
    check(text().includes('say **bold** and *it* ~~st~~ here'), 'one Ctrl+Z brings the formats back');

    // The text style menu.
    await select(at('plain'), at('plain') + 5);
    const selBefore = `${v.state.selection.main.from}-${v.state.selection.main.to}`;
    btn('heading')?.click();
    await settle(() => labels().length > 0);
    v.coordsAtPos(0);
    const styles = labels();
    check(styles.length === 7 && styles[0] === 'Normal text' && styles[2] === 'Heading 2', `the text style menu has Normal text and Heading 1 to 6 (${styles.length})`);
    // The styling bar stays when the headline dropdown is clicked.
    check(zb.formatBar.visible && `${v.state.selection.main.from}-${v.state.selection.main.to}` === selBefore, 'the bar and the selection stay while the text style menu is open');
    [...document.querySelectorAll<HTMLButtonElement>('.zb-menu-item')].find((b) => b.textContent?.includes('Heading 2'))?.click();
    // The heading is in the text, and the menu has closed.
    await settle(() => text().includes('## plain words') && !document.querySelector('.zb-menu'));
    v.coordsAtPos(0);
    check(text().includes('## plain words'), 'Heading 2 from the menu makes the line a heading');
    check(!document.querySelector('.zb-menu') && zb.formatBar.visible, 'after the choice the menu closes and the bar stays for the next action');
    await select(at('## plain') + 3, at('## plain') + 8);
    check(btn('heading')?.getAttribute('aria-pressed') === 'true' && btn('heading')?.textContent?.includes('2') === true, 'the text style button shows the heading level of the selection');

    // A block button.
    btn('quote')?.click();
    await settle(() => text().includes('> ## plain words'));
    check(text().includes('> ## plain words'), 'Quote quotes the line');
    v.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', bubbles: true, cancelable: true, ...(/Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true }) }));
    await settle(() => !text().includes('> ## plain words'));

    // The More menu in a narrow room.
    zb.formatBar.maxWidth = 200;
    await select(at('say'), at('say') + 3);
    const more = btn('more');
    const width = bar()!.getBoundingClientRect().width;
    const hiddenIds = [...(bar()?.querySelectorAll<HTMLButtonElement>('.zb-fb-button') ?? [])].filter((b) => b.hidden).map((b) => b.dataset.fk);
    check(!!more && !more.hidden && width <= 201 && hiddenIds.length > 0, `in a narrow room the bar fits (${Math.round(width)} px) and a More button shows (${hiddenIds.length} buttons in it)`);
    more?.click();
    await settle(() => labels().length > 0);
    v.coordsAtPos(0);
    const inMore = labels();
    check(inMore.includes('Quote') && inMore.includes('Bullet list'), `the More menu lists the buttons that do not fit (${inMore.join(', ')})`);
    check(zb.formatBar.visible, 'the bar stays while the More menu is open');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle(() => !document.querySelector('.zb-menu'));
    v.coordsAtPos(0);
    check(!document.querySelector('.zb-menu') && zb.formatBar.visible && document.activeElement === v.contentDOM, 'Esc closes the More menu, the bar stays, and the text has the focus');
    zb.formatBar.maxWidth = null;

    // Placement: above in the middle of the text, below on the first line.
    await select(at('plain'), at('plain') + 5);
    check(bar()?.dataset.side === 'above', 'the bar sits above a selection with room above it');
    // A selection at the very top of the scroll area: no room above it, so the bar goes below.
    const deep = at('deep words');
    v.dispatch({ selection: { anchor: deep } });
    // Scroll until the line touches the top of the editor area (the content has a top padding).
    for (let pass = 0; pass < 2; pass++) {
      if (pass === 0) v.scrollDOM.scrollTop = v.lineBlockAt(deep).top;
      else v.scrollDOM.scrollTop += (v.coordsAtPos(deep)?.top ?? 0) - v.scrollDOM.getBoundingClientRect().top - 2;
      // CodeMirror draws the new lines in its measure phase. A hidden pane has no frames, so run it now.
      v.scrollDOM.dispatchEvent(new Event('scroll'));
      await settle();
      v.coordsAtPos(0);
    }
    await select(deep, deep + 4);
    const sel = v.coordsAtPos(deep)!;
    const barBox = bar()!.getBoundingClientRect();
    const scrollerTop = v.scrollDOM.getBoundingClientRect().top;
    check(
      bar()?.dataset.side === 'below' && barBox.top >= sel.bottom,
      `with no room above, the bar sits below the selection (${bar()?.dataset.side}; text ${Math.round(sel.top)}, area ${Math.round(scrollerTop)}, bar ${Math.round(barBox.top)})`,
    );

    // Arrow keys.
    await select(at('plain'), at('plain') + 5);
    v.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', code: 'F10', altKey: true, bubbles: true, cancelable: true }));
    await settle(() => !!document.activeElement?.closest('.zb-formatbar'));
    const key = (k: string) => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    const focusId = () => document.activeElement?.getAttribute('data-fk');
    check(focusId() === 'format:bold', 'Alt+F10 moves the focus to the first button');
    key('ArrowRight');
    check(focusId() === 'format:italic', 'Right moves to the next button');
    key('End');
    check(focusId() === 'format:quote', 'End moves to the last button');
    key('ArrowRight');
    check(focusId() === 'format:bold', 'Right on the last button goes round to the first');
    key('Escape');
    await settle(() => document.activeElement === v.contentDOM);
    check(document.activeElement === v.contentDOM, 'Esc gives the focus back to the text');
  } finally {
    zb.formatBar.maxWidth = null;
    closeDoc('toolbar-check');
    await settle(() => !host());
  }
  $('shell-test').textContent = out.join('\n');
  return out;
}
