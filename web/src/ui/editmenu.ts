// The editor context menu (ARCHITECTURE.md 19.6) and the edit items that the
// spelling menu (16.4) shares. The page shows its own menu only with the
// chrome row (the Tauri shell). Without it, the native menu of the webview stays.
import { redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { hasOutsideStep, runOutsideStep, showHistory } from './historylink';
import { linkAt, removeLink, type FormatAction, type LinkAt } from '../format';
import { isMarkdownView } from '../md/context';
import { runFormatAction } from './formatbar';
import { markdownToHtml } from '../md/html';
import { pasteBlock, pasteHtml } from '../md/paste';
import { htmlToPlainText } from '../md/fromhtml';
import { openLink } from '../md/links';
import { classifyLink } from '../paths';
import { showMenu, type MenuItem } from '../widgets/menu';
import { chordCaps } from './settings/model';
import { currentSettings, shellCall, ui } from './store';
import { t, tOr } from '../i18n';

/** The current chord of a key action of 13.1 as a menu shows it (Ctrl+Shift+T), or nothing when it has none. */
export function chordHint(action: string): string | undefined {
  const chord = currentSettings().keymap[action];
  return chord ? chordCaps(chord).join('+') : undefined;
}

/** "Reopen closed tab" (13.1) for the tab menu and the title bar menu. A Shell with nothing to reopen does nothing. */
export function reopenItem(): MenuItem {
  return {
    label: t('ui.editmenu.reopen_closed_tab'),
    hint: chordHint('reopenClosedTab'),
    action: () => void shellCall('reopenClosedTab').catch((e) => console.warn('[zettelblock] reopenClosedTab failed', e)),
  };
}

/** Undo agent change, Redo agent change, and the History list of a tab (3.5), for the editor and tab menus. */
export function agentItems(docId: string): MenuItem[] {
  return [
    { label: t('ui.editmenu.undo_agent_change'), hint: chordHint('undoAgentChange'), disabled: !hasOutsideStep(docId, 'undo'), action: () => runOutsideStep(docId, 'undo') },
    { label: t('ui.editmenu.redo_agent_change'), hint: chordHint('redoAgentChange'), disabled: !hasOutsideStep(docId, 'redo'), action: () => runOutsideStep(docId, 'redo') },
    { label: t('ui.editmenu.agent_history'), hint: chordHint('agentHistory'), action: () => showHistory(docId) },
  ];
}

/** The clipboard as the menu reads it: the text, and the copied HTML fragment or null. */
export interface ClipboardContent {
  text: string;
  html: string | null;
}

/**
 * Read the clipboard through the Tauri shell (`clipboardRead`, 19.4) on all three systems, because WebKit
 * asks the user for each page read. A clipboard with only HTML gives "" as its text.
 */
async function shellClipboard(): Promise<ClipboardContent> {
  const r = await shellCall('clipboardRead');
  return { text: typeof r.text === 'string' ? r.text : '', html: typeof r.html === 'string' ? r.html : null };
}

/** The text of the clipboard, or the plain text of its HTML when it has no text. */
function textOf(c: ClipboardContent): string {
  return c.text || (c.html ? htmlToPlainText(c.html) : '');
}

/** Read the clipboard text (Paste as plain text). Without the Shell, WebView2 lets the page read it. */
export async function readClipboard(): Promise<string> {
  if (ui.chromeActive) return textOf(await shellClipboard());
  return navigator.clipboard.readText();
}

/** For the harness: the HTML that readClipboardContent gives (null: the real clipboard). */
let clipboardHtmlForTest: string | null = null;
export function setClipboardHtmlForTest(html: string | null) {
  clipboardHtmlForTest = html;
}

/**
 * The text and the HTML of the clipboard for the Paste item of the menu (19.6). The Tauri shell reads both
 * on Windows, macOS, and Linux. Without the Shell, WebView2 and Chromium let the page
 * read the HTML. Elsewhere the menu pastes the text.
 */
export async function readClipboardContent(): Promise<ClipboardContent> {
  if (clipboardHtmlForTest !== null) return { text: await readClipboard(), html: clipboardHtmlForTest };
  if (ui.chromeActive) return shellClipboard();
  return { text: await navigator.clipboard.readText(), html: await pageClipboardHtml() };
}

/** The HTML of the clipboard through the page's own clipboard API, or null. */
async function pageClipboardHtml(): Promise<string | null> {
  if (ui.host?.platform !== 'windows' || !navigator.clipboard?.read) return null;
  try {
    for (const item of await navigator.clipboard.read()) {
      if (item.types.includes('text/html')) return await (await item.getType('text/html')).text();
    }
  } catch {
    // No permission or no HTML: the plain text follows.
  }
  return null;
}

/**
 * The shortcut of an edit action as the platform shows it: Ctrl+X, or Cmd+X on macOS, with the key names
 * of the UI language (Strg+X in German). `shift` adds Shift (Ctrl+Shift+V).
 */
export function editHint(letter: string, shift = false): string {
  const mod = ui.host?.platform === 'macos' ? 'cmd' : 'ctrl';
  return chordCaps(`${mod}${shift ? '+shift' : ''}+${letter.toLowerCase()}`).join('+');
}

/** Cut, Copy, and Paste for a view. Cut and Copy need a selection. */
export function editItems(view: EditorView): MenuItem[] {
  const empty = view.state.selection.ranges.every((r) => r.empty);
  const readOnly = view.state.readOnly;
  return [
    {
      label: t('ui.editmenu.cut'),
      hint: editHint('X'),
      disabled: empty || readOnly,
      action: () => {
        view.focus();
        document.execCommand('cut');
      },
    },
    {
      label: t('ui.editmenu.copy'),
      hint: editHint('C'),
      disabled: empty,
      action: () => {
        view.focus();
        document.execCommand('copy');
      },
    },
    {
      label: t('ui.editmenu.paste'),
      hint: editHint('V'),
      disabled: readOnly,
      action: () => {
        view.focus();
        // Formatted text becomes markdown in a markdown view (19.6), as with Ctrl+V.
        void readClipboardContent()
          .then((clip) => {
            // A block of cells on a normal line becomes a table, as with Ctrl+V (md/paste.ts).
            if (pasteBlock(view, textOf(clip), clip.html)) return;
            if (clip.html && pasteHtml(view, clip.html)) return;
            const text = textOf(clip);
            if (text) view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true });
          })
          .catch((e) => console.warn('[zettelblock] paste failed', e));
      },
    },
  ];
}

/** The Format submenu (5.2): every format action with its chord. Only for a markdown view. */
export function formatMenu(view: EditorView): MenuItem {
  const item = (label: string, action: FormatAction): MenuItem => ({ label, hint: chordHint(action), action: () => runFormatAction(view, action) });
  return {
    label: t('ui.editmenu.format'),
    submenu: [
      item(t('ui.editmenu.bold'), 'bold'),
      item(t('ui.editmenu.italic'), 'italic'),
      item(t('ui.editmenu.strikethrough'), 'strikethrough'),
      item(t('ui.editmenu.highlight'), 'highlight'),
      item(t('ui.editmenu.inline_code'), 'inlineCode'),
      item(t('ui.editmenu.link'), 'link'),
      'separator',
      item(t('ui.editmenu.heading_1'), 'heading1'),
      item(t('ui.editmenu.heading_2'), 'heading2'),
      item(t('ui.editmenu.heading_3'), 'heading3'),
      item(t('ui.editmenu.heading_4'), 'heading4'),
      item(t('ui.editmenu.heading_5'), 'heading5'),
      item(t('ui.editmenu.heading_6'), 'heading6'),
      item(t('ui.editmenu.normal_text'), 'normalText'),
      'separator',
      item(t('ui.editmenu.bullet_list'), 'bulletList'),
      item(t('ui.editmenu.numbered_list'), 'numberedList'),
      item(t('ui.editmenu.task_list'), 'taskList'),
      item(t('ui.editmenu.quote'), 'quote'),
    ],
  };
}

/** What the editor menu needs from main.ts: the link popup, Find, and Paste as plain text. */
export interface EditorMenuHost {
  editLink(view: EditorView): void;
  findSelection(view: EditorView): void;
  pastePlain(view: EditorView): void;
  /** Settings at the spelling section (the Spelling submenu of the spelling menu). */
  openSpellSettings(): void;
}

let menuHost: EditorMenuHost | null = null;

/** main.ts sets the host once. */
export function setEditorMenuHost(host: EditorMenuHost) {
  menuHost = host;
}

/**
 * Put text on the clipboard in one or two formats (plain text and HTML). A copy event writes them, so
 * it works in every webview without a permission prompt (the menu click is the user action).
 */
export function copyToClipboard(plain: string, html?: string) {
  const onCopy = (e: ClipboardEvent) => {
    e.preventDefault();
    e.clipboardData?.setData('text/plain', plain);
    if (html !== undefined) e.clipboardData?.setData('text/html', html);
  };
  document.addEventListener('copy', onCopy, { once: true, capture: true });
  const done = document.execCommand('copy');
  document.removeEventListener('copy', onCopy, { capture: true });
  // A webview that refuses the copy command: the asynchronous clipboard API instead.
  if (!done) {
    const types: Record<string, Blob> = { 'text/plain': new Blob([plain], { type: 'text/plain' }) };
    if (html !== undefined) types['text/html'] = new Blob([html], { type: 'text/html' });
    void navigator.clipboard?.write([new ClipboardItem(types)]).catch(() => navigator.clipboard?.writeText(plain));
  }
}

/** Insert a block (a table, a rule, a code block) at the cursor: on its own lines, with a blank line around it. */
function insertBlock(view: EditorView, block: string, cursorOffset: number) {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  const empty = line.text.trim() === '';
  const from = empty ? line.from : line.to;
  const before = empty ? (line.number > 1 && state.doc.line(line.number - 1).text.trim() !== '' ? '\n' : '') : '\n\n';
  const insert = `${before}${block}\n`;
  view.dispatch({ changes: { from, to: empty ? line.to : line.to, insert }, selection: { anchor: from + before.length + cursorOffset }, userEvent: 'input', scrollIntoView: true });
  view.focus();
}

/** The Insert submenu (19.6): a table, a link, a horizontal rule, or a code block at the cursor. */
function insertMenu(view: EditorView): MenuItem {
  const table = '|  |  |\n| --- | --- |\n|  |  |';
  return {
    label: tOr('ui.editmenu.insert', 'Insert'),
    submenu: [
      { label: tOr('ui.editmenu.insert_table', 'Table'), action: () => insertBlock(view, table, 2) },
      { label: tOr('ui.editmenu.insert_link', 'Link…'), hint: chordHint('link'), action: () => runFormatAction(view, 'link') },
      { label: tOr('ui.editmenu.insert_rule', 'Horizontal rule'), action: () => insertBlock(view, '---', 3) },
      { label: tOr('ui.editmenu.insert_code_block', 'Code block'), action: () => insertBlock(view, '```\n\n```', 4) },
    ],
  };
}

/** The link under the pointer (or the cursor), for the link items of the menu. */
function linkUnder(view: EditorView, x: number, y: number): LinkAt | null {
  const pos = view.posAtCoords({ x, y });
  if (pos !== null) {
    const at = linkAt(view.state.update({ selection: EditorSelection.cursor(pos) }).state);
    if (at) return at;
  }
  return linkAt(view.state);
}

/** The link items (19.6): Open link, Copy link address, Edit link, Remove link. */
function linkItems(view: EditorView, at: LinkAt): MenuItem[] {
  return [
    {
      label: tOr('ui.editmenu.open_link', 'Open link'),
      action: () => {
        const c = classifyLink(at.url);
        openLink(view, c.kind, c.target);
      },
    },
    { label: tOr('ui.editmenu.copy_link_address', 'Copy link address'), action: () => copyToClipboard(at.url) },
    {
      label: tOr('ui.editmenu.edit_link', 'Edit link…'),
      action: () => {
        view.dispatch({ selection: EditorSelection.cursor(at.from + 1) });
        menuHost?.editLink(view);
      },
    },
    {
      label: tOr('ui.editmenu.remove_link', 'Remove link'),
      disabled: view.state.readOnly,
      action: () => {
        view.dispatch(removeLink(view.state, at));
        view.focus();
      },
    },
  ];
}

/** Settings at the spelling section. */
export function openSpellSettings() {
  menuHost?.openSpellSettings();
}

/** The menu for a right-click in the editor where no table or spelling menu applies. */
export function openEditorMenu(view: EditorView, x: number, y: number) {
  showMenu(editorMenuItems(view, x, y), x, y, { label: t('ui.menu.edit'), scroller: view.scrollDOM, onClose: (refocus) => refocus && view.focus() });
}

/** The items of the editor menu. The spelling menu puts its own entries above them. */
export function editorMenuItems(view: EditorView, x: number, y: number): MenuItem[] {
  const docId = view.dom.closest<HTMLElement>('.zb-view')?.dataset.docId;
  const markdown = isMarkdownView(view);
  const readOnly = view.state.readOnly;
  const sel = view.state.selection.main;
  const link = markdown ? linkUnder(view, x, y) : null;
  const mac = ui.host?.platform === 'macos';
  return [
      {
        label: tOr('ui.editmenu.undo', 'Undo'),
        hint: editHint('Z'),
        disabled: readOnly || undoDepth(view.state) === 0,
        action: () => {
          undo(view);
          view.focus();
        },
      },
      {
        label: tOr('ui.editmenu.redo', 'Redo'),
        hint: mac ? editHint('Z', true) : editHint('Y'),
        disabled: readOnly || redoDepth(view.state) === 0,
        action: () => {
          redo(view);
          view.focus();
        },
      },
      'separator',
      ...editItems(view),
      {
        label: tOr('ui.editmenu.paste_plain_text', 'Paste as plain text'),
        hint: chordHint('pastePlainText'),
        disabled: readOnly,
        action: () => menuHost?.pastePlain(view),
      },
      ...(markdown
        ? [
            {
              label: tOr('ui.editmenu.copy_rich_text', 'Copy as rich text'),
              disabled: sel.empty,
              action: () => {
                const md = view.state.sliceDoc(sel.from, sel.to);
                copyToClipboard(md, markdownToHtml(md));
                view.focus();
              },
            } satisfies MenuItem,
          ]
        : []),
      'separator',
      ...(link ? ([...linkItems(view, link), 'separator'] as MenuItem[]) : []),
      {
        label: tOr('ui.editmenu.find_selection', 'Find selection'),
        hint: chordHint('find'),
        disabled: sel.empty || view.state.sliceDoc(sel.from, sel.to).includes('\n'),
        action: () => menuHost?.findSelection(view),
      },
      'separator',
      ...(markdown ? ([formatMenu(view), insertMenu(view), 'separator'] as const) : []),
      {
        label: t('ui.editmenu.select_all'),
        hint: editHint('A'),
        action: () => {
          view.focus();
          view.dispatch({ selection: { anchor: 0, head: view.state.doc.length }, userEvent: 'select' });
        },
      },
      ...(docId ? (['separator', ...agentItems(docId)] as const) : []),
  ];
}
