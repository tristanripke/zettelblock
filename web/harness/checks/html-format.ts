// The htmlFormatCheck group of the test page: npm run harness -- --only htmlFormatCheck.
import { EditorView } from '@codemirror/view';
import { CATALOGS } from '../../src/i18n';
import { shellCall } from '../../src/ui/store';
import { fakeSettings, lastOpenLink, lastViewStates, setLastOpenLink } from '../shell/state';
import { closeDoc, openDoc, settle, showDoc, view } from '../shell/tabs';

/**
 * The What's new card (19.5): no card after an install, the card on the first
 * start after an update (host.updatedFrom), after the first-start card. Never modal and never takes the
 * focus, and one click or Esc closes it. The setting turns it off, but not the privacy line. German notes
 * and links, About, What's new, F6, and the switch in Settings, Updates.
 */
/**
 * Basic HTML in markdown and the Render HTML switch (ARCHITECTURE.md 5.1), a global setting and the tab menu.
 * The text is made up for the check.
 */
export async function htmlFormatCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const text = [
    '# Page',
    '',
    '<h2>Gift ideas</h2><br><p>Plain words with <strong>strong</strong>, <em>em</em> and <a href="https://example.com/shoes">a shop link</a>.</p><ul><li>one</li><li>two</li></ul>',
    '',
    '<p>Evil</p><script>window.__zbPwned = 9</script>',
    '',
    'A markdown line with <b>inline</b> tags stays as it is.',
    '',
    '| Item | Values |',
    '| --- | --- |',
    '| a | first<br>second |',
    '',
  ].join('\n');
  const id = `htmlfmt-doc-${Date.now() % 100000}`;
  openDoc(id, text, `C:\\Html\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text);
  const view = zb.active()!.view;
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  const block = () => view.dom.querySelector<HTMLElement>('.cm-html-block');
  const cellBreaks = () => [...view.dom.querySelectorAll<HTMLElement>('.cm-table-widget td')].find((c) => c.textContent?.startsWith('first'))?.querySelectorAll('br').length ?? -1;
  // The HTML block and the table show.
  await settle(() => !!block() && cellBreaks() !== -1);
  const b = block();
  check(
    !!b && !!b.querySelector('h2') && !!b.querySelector('p strong') && !!b.querySelector('p em') && b.querySelectorAll('ul li').length === 2 && !!b.querySelector('br'),
    'an HTML block renders its heading, paragraph, bold, italic, list and break',
  );
  check(view.dom.querySelectorAll('.cm-html-block').length === 2 && (view.contentDOM.textContent ?? '').includes('<script>'), 'a block with a script stays its source, and nothing in it ran');
  check((window as unknown as { __zbPwned?: number }).__zbPwned === undefined, 'the script did not run');
  const mixedLine = [...view.dom.querySelectorAll<HTMLElement>('.cm-html-block')].find((b) => b.textContent?.startsWith('A markdown line'));
  check(!!mixedLine?.querySelector('b') && !(view.contentDOM.textContent ?? '').includes('<b>inline</b>'), 'a markdown line with HTML tags renders them too');
  // The link opens as a markdown link does.
  setLastOpenLink(null);
  const link = b?.querySelector<HTMLElement>('.cm-rendered-link');
  link?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  await settle(() => lastOpenLink !== null);
  const opened = lastOpenLink as { kind: string; target: string } | null;
  check(opened?.kind === 'url' && opened.target === 'https://example.com/shoes', `a click on the link opens it through the Shell (${opened?.target ?? 'nothing'})`);
  check(cellBreaks() === 1, 'a <br> in a table cell breaks the line');

  // The setting off: the HTML shows as source, markdown stays formatted.
  await shellCall('updateSettings', { renderHtml: false });
  await settle(() => !block());
  check(!block() && (view.contentDOM.textContent ?? '').includes('<h2>Gift ideas</h2>') && cellBreaks() === 0, 'with Render HTML off, the block and the <br> show their source');
  const heading = view.dom.querySelector<HTMLElement>('.cm-line.cm-h1');
  check(!!heading && heading.textContent === 'Page', 'markdown stays formatted with Render HTML off (the heading, its # hidden)');
  await shellCall('updateSettings', { renderHtml: true });
  await settle(() => !!block() && cellBreaks() !== -1);
  check(!!block() && cellBreaks() === 1, 'with Render HTML on again, it renders');

  // The tab menu: the tab keeps its own choice, also against the setting.
  const tabMenu = async (rendered: boolean) => {
    const tab = document.querySelector<HTMLElement>(`.zb-tab[data-tab="${id}"]`);
    const r = tab?.getBoundingClientRect();
    tab?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: (r?.left ?? 0) + 10, clientY: (r?.top ?? 0) + 10, button: 2 }));
    const label = CATALOGS.en?.['ui.tabstrip.render_html'] ?? 'Render HTML';
    const find = () => [...document.querySelectorAll<HTMLElement>('.zb-menu-item')].find((i) => i.querySelector('.zb-menu-label')?.textContent === label);
    await settle(() => !!find());
    const item = find();
    const checked = item?.getAttribute('aria-checked');
    item?.click();
    // The tab shows the HTML rendered or as source, as the click asked.
    await settle(() => !!block() === rendered);
    return { found: !!item, checked };
  };
  const first = await tabMenu(false);
  check(first.found && first.checked === 'true' && !block(), `the tab menu has Render HTML, checked, and turns it off for this tab (${JSON.stringify(first)})`);
  // The page sends the view state of the tab after a short delay.
  await settle(() => lastViewStates.get(id)?.renderHtml === false, 5000);
  check(lastViewStates.get(id)?.renderHtml === false && fakeSettings.renderHtml === true, 'the choice goes into the tab view state, and the setting stays on');
  const second = await tabMenu(true);
  check(second.checked === 'false' && !!block(), 'the tab menu turns it on again');
  await shellCall('updateSettings', { renderHtml: false });
  // The page has the new settings.
  await settle();
  check(!!block(), 'a tab with its own choice keeps it when the setting changes');
  await shellCall('updateSettings', { renderHtml: true });
  await settle();
  closeDoc(id);
  await settle(() => !document.querySelector(`.zb-view[data-doc-id="${id}"]`));
  return out;
}
