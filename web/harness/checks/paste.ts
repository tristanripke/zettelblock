// The pasteCheck group of the test page: npm run harness -- --only pasteCheck.
import { EditorView } from '@codemirror/view';
import { setClipboardHtmlForTest } from '../../src/ui/editmenu';
import { MAC } from '../env';
import { $ } from '../kit';
import { fakeClipboard } from '../shell/state';
import { closeDoc, openDoc, settle, setViewMode, showDoc } from '../shell/tabs';

export async function pasteCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  openDoc('paste-check', 'Start\n', null, 'markdown');
  showDoc('paste-check');
  const host = () => document.querySelector<HTMLElement>('.zb-view[data-doc-id="paste-check"]');
  await settle(() => !!host() && !!zb.active()?.view.dom.closest('.zb-view[data-doc-id="paste-check"]'));
  const v = zb.active()!.view;
  const text = () => v.state.doc.toString();
  // The paste has changed the text of the view, which was `from` before.
  const pasted = (view: EditorView, from = 'Start\n') => settle(() => view.state.doc.toString() !== from);
  const reset = (doc = 'Start\n') => v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: doc }, selection: { anchor: doc.length } });
  const paste = (html: string | null, plain: string) => {
    const dt = new DataTransfer();
    if (html !== null) dt.setData('text/html', html);
    dt.setData('text/plain', plain);
    v.focus();
    v.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  };
  const html = '<p>Hi <b>there</b>, see <a href="https://zettelblock.app">the site</a>.</p><ul><li>one</li><li>two</li></ul>';
  const plain = 'Hi there, see the site.\none\ntwo';
  const undoKey = () =>
    v.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', bubbles: true, cancelable: true, ...(/Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true }) }));
  try {
    reset();
    paste(html, plain);
    await pasted(v);
    check(text() === 'Start\nHi **there**, see [the site](https://zettelblock.app).\n\n- one\n- two', `Ctrl+V with formatted text pastes markdown (${JSON.stringify(text())})`);
    undoKey();
    await settle(() => text() === 'Start\n');
    check(text() === 'Start\n', 'one Ctrl+Z takes the whole paste back');

    reset();
    paste(null, 'just *plain* text');
    await pasted(v);
    check(text() === 'Start\njust *plain* text', 'a paste without formatting stays the plain text');

    reset();
    paste('<div style="white-space: pre"><span style="color:#569cd6">const</span> a = b * c;</div>', 'const a = b * c;');
    await pasted(v);
    check(text() === 'Start\nconst a = b * c;', 'code copied from a code editor stays the plain text, with no backslashes');

    reset();
    paste('<p><b>x</b> <a href="javascript:alert(1)">bad</a></p><script>alert(2)</script><img src="data:image/png;base64,AA" alt="pic">', 'x bad');
    await pasted(v);
    check(!/javascript|alert|data:/.test(text()) && text().includes('**x** bad'), `nothing unsafe survives (${JSON.stringify(text())})`);

    // The menu's Paste reads the HTML too: through the Shell (clipboardRead, 19.4) on every system.
    const menuPaste = async (target: EditorView) => {
      const c = target.coordsAtPos(0)!;
      const from = target.state.doc.toString();
      target.contentDOM.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: c.left + 2, clientY: (c.top + c.bottom) / 2, button: 2 }));
      const item = () => [...document.querySelectorAll<HTMLButtonElement>('.zb-menu-item')].find((b) => b.querySelector('.zb-menu-label')?.textContent === 'Paste');
      await settle(() => !!item());
      item()?.click();
      // The page reads the clipboard through the Shell, then pastes.
      await pasted(target, from);
    };
    const plainKey = () =>
      v.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'V', code: 'KeyV', shiftKey: true, bubbles: true, cancelable: true, ...(MAC ? { metaKey: true } : { ctrlKey: true }) }));
    reset();
    fakeClipboard.html = html;
    await menuPaste(v);
    check(text().includes('Hi **there**') && text().includes('- two'), `Paste in the menu pastes markdown from the HTML of clipboardRead (${JSON.stringify(text())})`);

    // Paste as plain text: the text only, even with HTML on the clipboard.
    reset();
    plainKey();
    await pasted(v);
    check(text() === 'Start\nText from the fake clipboard', `Paste as plain text (Ctrl+Shift+V) pastes only the text (${JSON.stringify(text())})`);

    // A clipboard with HTML but no text (some programs write only HTML): Paste as plain text takes the text of the HTML.
    reset();
    fakeClipboard.text = '';
    plainKey();
    await pasted(v);
    check(text() === 'Start\nHi there, see the site.\none\ntwo', `with only HTML on the clipboard, Paste as plain text pastes its text (${JSON.stringify(text())})`);
    fakeClipboard.text = 'Text from the fake clipboard';
    fakeClipboard.html = null;

    // A plain text view keeps the plain paste.
    setViewMode('plain', 'paste-check');
    await settle(() => host()?.dataset.mode === 'plain');
    const pv = zb.active()!.view;
    pv.dispatch({ changes: { from: 0, to: pv.state.doc.length, insert: 'Start\n' }, selection: { anchor: 6 } });
    const dt = new DataTransfer();
    dt.setData('text/html', html);
    dt.setData('text/plain', plain);
    pv.focus();
    pv.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    await pasted(pv);
    check(pv.state.doc.toString() === `Start\n${plain}`, 'in a plain text view the paste stays the plain text');

    // The menu's Paste in a plain text view, with only HTML on the clipboard: the text of the HTML.
    pv.dispatch({ changes: { from: 0, to: pv.state.doc.length, insert: '' }, selection: { anchor: 0 } });
    fakeClipboard.text = '';
    fakeClipboard.html = html;
    await menuPaste(pv);
    check(pv.state.doc.toString() === 'Hi there, see the site.\none\ntwo', `in a plain text view the menu pastes the text of the HTML (${JSON.stringify(pv.state.doc.toString())})`);
  } finally {
    fakeClipboard.text = 'Text from the fake clipboard';
    fakeClipboard.html = null;
    setClipboardHtmlForTest(null);
    closeDoc('paste-check');
    await settle(() => !host());
  }
  $('shell-test').textContent = out.join('\n');
  return out;
}
