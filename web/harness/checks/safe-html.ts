// The safeHtmlCheck group of the test page: npm run harness -- --only safeHtmlCheck.
import { EditorView } from '@codemirror/view';
import { syntaxTreeAvailable } from '@codemirror/language';
import { closeDoc, openDoc, settle, showDoc, view } from '../shell/tabs';

/**
 * The safe HTML subset in the live editor (ARCHITECTURE.md 5.1). The images are data URLs, so they load in the test page.
 */
export async function safeHtmlCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const svg = (fill: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40" fill="${fill}"/></svg>`)}`;
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const w = window as unknown as { __zbPwned?: number };
  delete w.__zbPwned;
  const text = [
    '# HTML',
    '',
    `<picture><source media="(prefers-color-scheme: dark)" srcset="${svg('#222')}"><img src="${svg('#eee')}" alt="Hero"></picture>`,
    '',
    '<p align="center">',
    `  <a href="https://zettelblock.app"><img src="${svg('#4a9351')}" alt="Badge"></a>`,
    '</p>',
    '',
    `<img src="${svg('#c00')}" onerror="window.__zbPwned=1" onload="window.__zbPwned=2" style="position:fixed;top:0" class="evil" alt="Evil">`,
    '',
    '<img src="javascript:window.__zbPwned=3" alt="Bad">',
    '',
    `<div><img src="${svg('#00c')}"></div>`,
    '',
    '<blink>unknown tag</blink>',
    '',
    'The end.',
    '',
  ].join('\n');
  const id = `html-doc-${Date.now() % 100000}`;
  openDoc(id, text, `C:\\Html\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text);
  const view = zb.active()!.view;
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  const blocks = () => [...view.dom.querySelectorAll<HTMLElement>('.cm-html-block')];
  // The text is parsed to its end and the HTML blocks are drawn.
  await settle(() => syntaxTreeAvailable(view.state, view.state.doc.length) && blocks().length > 0);
  check(blocks().length === 4, `the picture, the centered paragraph and two images render, but the div block and the unknown tag do not (${blocks().length} blocks)`);
  const source = view.contentDOM.textContent ?? '';
  check(source.includes('<div><img') && source.includes('<blink>unknown tag</blink>'), 'a block with an element outside the subset and an unknown tag stay as source text');
  // The picture: both images, and the theme of the app shows one.
  const root = document.documentElement;
  const theme = root.dataset.theme;
  const pic = blocks()[0];
  const shown = () => [...pic.querySelectorAll('img')].filter((i) => getComputedStyle(i).display !== 'none').map((i) => (i.classList.contains('is-dark') ? 'is-dark' : i.classList.contains('is-light') ? 'is-light' : 'none'));
  root.dataset.theme = 'light';
  await settle();
  const light = shown();
  root.dataset.theme = 'dark';
  await settle();
  const dark = shown();
  if (theme) root.dataset.theme = theme;
  else delete root.dataset.theme;
  check(light.join() === 'is-light' && dark.join() === 'is-dark', `a <picture> follows the theme of the app (light ${light.join()}, dark ${dark.join()})`);
  const centred = blocks()[1];
  const link = centred.querySelector<HTMLElement>('.cm-html-image.is-link');
  check(!!centred.querySelector('p.is-center') && link?.dataset.linkTarget === 'https://zettelblock.app' && link?.dataset.linkKind === 'url', '<p align="center"> centers, and a link around an image keeps its target');
  // Nothing of the source attributes reaches the page.
  // The image has loaded or failed, so any handler on it would have run by now.
  await settle(() => blocks()[2]?.querySelector('img')?.complete !== false);
  const evil = blocks()[2].querySelector('img');
  check(!!evil && evil.getAttribute('style') !== 'position:fixed;top:0' && !evil.hasAttribute('onerror') && !evil.hasAttribute('onload') && !evil.classList.contains('evil') && w.__zbPwned === undefined, `an allowed image drops on*, style and class, and no handler ran (${w.__zbPwned ?? 'none'})`);
  check(blocks()[3].querySelector('.cm-image-missing')?.textContent === 'Bad' && !blocks()[3].querySelector('img'), 'an image with a javascript: source shows its alt text, with no image');
  // The cursor in a block shows its source, and outside it renders again.
  const picLine = view.state.doc.line(3);
  // The source shows only in a focused editor, as for tables and math.
  view.focus();
  view.dispatch({ selection: { anchor: picLine.from + 2 } });
  // With focus, the block leaves its drawing and shows its source.
  await settle(() => !view.hasFocus || blocks().length !== 4);
  if (!view.hasFocus) {
    check(true, 'the source reveal needs window focus, which this test page has not (skipped)');
  } else {
    check(blocks().length === 3 && (view.contentDOM.textContent ?? '').includes('<picture><source'), `with the cursor in the <picture> block, its source shows (${blocks().length} blocks)`);
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    await settle(() => blocks().length === 4);
    check(blocks().length === 4, 'with the cursor out again, it renders');
  }
  closeDoc(id);
  await settle();
  return out;
}
