import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WINDOW_STATE,
  parseHost,
  parseTabInfo,
  parseTabState,
  parseUpdateState,
  parseWindowState,
  TabModel,
  type TabInfo,
} from '../src/ui/state';
import type { PaneNode } from '../src/panes';

const tab = (tabId: string, extra: Partial<TabInfo> = {}): TabInfo => ({
  tabId,
  path: `C:\\notes\\${tabId}.md`,
  title: `${tabId}.md`,
  dirty: false,
  active: false,
  deletedOnDisk: false,
  mode: 'markdown',
  tooLarge: false,
  ...extra,
});

describe('host (19.4)', () => {
  it('takes the three platforms', () => {
    expect(parseHost({ type: 'host', platform: 'linux', version: '0.2.0', fileUrlBase: 'zettelblockfile://localhost/', instance: 'dev' })).toEqual({
      platform: 'linux',
      version: '0.2.0',
      fileUrlBase: 'zettelblockfile://localhost/',
      instance: 'dev',
      locale: null,
      settingsSections: null,
      editorMenu: false,
      updatedFrom: null,
      writeAcks: false,
    });
    expect(parseHost({ platform: 'macos' })).toEqual({ platform: 'macos', version: null, fileUrlBase: null, instance: null, locale: null, settingsSections: null, editorMenu: false, updatedFrom: null, writeAcks: false });
  });

  it('takes write acks only when the Shell says so', () => {
    expect(parseHost({ platform: 'windows', writeAcks: true })?.writeAcks).toBe(true);
    expect(parseHost({ platform: 'windows', writeAcks: 'yes' })?.writeAcks).toBe(false);
  });

  it('takes the language of the system', () => {
    expect(parseHost({ platform: 'windows', locale: 'de-DE' })?.locale).toBe('de-DE');
    expect(parseHost({ platform: 'windows', locale: 7 })?.locale).toBeNull();
  });

  it('takes the version of the last privacy note the user closed or read, when the Shell keeps it', () => {
    expect(parseHost({ platform: 'windows', privacyNoticeSeen: '1.0.0' })?.privacyNoticeSeen).toBe('1.0.0');
    expect(parseHost({ platform: 'windows' })?.privacyNoticeSeen).toBeUndefined();
    expect(parseHost({ platform: 'windows', privacyNoticeSeen: 5 })?.privacyNoticeSeen).toBeUndefined();
  });

  it('takes the version before an update', () => {
    expect(parseHost({ platform: 'windows', updatedFrom: '0.1.0' })?.updatedFrom).toBe('0.1.0');
    expect(parseHost({ platform: 'windows', updatedFrom: '' })?.updatedFrom).toBeNull();
    expect(parseHost({ platform: 'windows', updatedFrom: 3 })?.updatedFrom).toBeNull();
  });

  it('turns on the editor menu without the chrome row only on a true editorMenu', () => {
    expect(parseHost({ platform: 'windows', editorMenu: true })?.editorMenu).toBe(true);
    expect(parseHost({ platform: 'windows', editorMenu: 'yes' })?.editorMenu).toBe(false);
  });

  it('takes the sections of the settings popup that a host shows', () => {
    expect(parseHost({ platform: 'windows', settingsSections: ['appearance', 'editor', 7, 'keyboard'] })?.settingsSections).toEqual(['appearance', 'editor', 'keyboard']);
  });

  it('refuses an unknown platform', () => {
    expect(parseHost({ platform: 'darwin' })).toBeNull();
    expect(parseHost(null)).toBeNull();
  });

  it('treats an empty instance as the normal app', () => {
    expect(parseHost({ platform: 'windows', instance: '' })?.instance).toBeNull();
  });
});

describe('windowState (19.3, 19.4)', () => {
  it('merges the changed fields into the last state', () => {
    const a = parseWindowState({ maximized: true, insetLeft: 78 });
    expect(a).toEqual({ ...DEFAULT_WINDOW_STATE, maximized: true, insetLeft: 78 });
    const b = parseWindowState({ focused: false }, a);
    expect(b).toEqual({ ...a, focused: false });
  });

  it('keeps the last value for a field with a wrong type', () => {
    const prev = parseWindowState({ maximized: true, titleBar: 'system', doubleClick: 'menu' });
    const next = parseWindowState({ maximized: 'yes', titleBar: 'native', doubleClick: 'shade', insetLeft: -4, accentColor: 'blue' }, prev);
    expect(next).toEqual(prev);
  });

  it('reads a Linux button layout and drops unknown items', () => {
    const s = parseWindowState({ buttonLayout: { side: 'left', buttons: ['close', 'appmenu', 'minimize', 'close', 'maximize'], style: 'yaru' } });
    expect(s.buttonLayout).toEqual({ side: 'left', buttons: ['close', 'minimize', 'maximize'], style: 'yaru' });
  });

  it('takes null as no buttons (macOS) and refuses a broken layout', () => {
    const win = parseWindowState({ buttonLayout: { side: 'right', buttons: ['minimize', 'maximize', 'close'], style: 'windows' } });
    expect(parseWindowState({ buttonLayout: null }, win).buttonLayout).toBeNull();
    expect(parseWindowState({ buttonLayout: { side: 'top', buttons: [], style: 'yaru' } }, win).buttonLayout).toEqual(win.buttonLayout);
  });

  it('takes a #rrggbb accent color or null', () => {
    expect(parseWindowState({ accentColor: '#E95420' }).accentColor).toBe('#E95420');
    expect(parseWindowState({ accentColor: null }, { ...DEFAULT_WINDOW_STATE, accentColor: '#000000' }).accentColor).toBeNull();
  });
});

describe('tabState (19.4)', () => {
  it('reads TabInfo and fills a missing title from the path', () => {
    expect(parseTabInfo({ tabId: 't1', path: '/home/ana/notes/plan.md' })).toEqual({
      tabId: 't1',
      path: '/home/ana/notes/plan.md',
      title: 'plan.md',
      dirty: false,
      active: false,
      deletedOnDisk: false,
      mode: 'markdown',
      tooLarge: false,
    });
    expect(parseTabInfo({ tabId: 't2', path: null })?.title).toBe('Untitled');
    expect(parseTabInfo({ tabId: 't3', mode: 'table', tooLarge: true })).toMatchObject({ mode: 'table', tooLarge: true });
    expect(parseTabInfo({ tabId: 't4', mode: 'html' })?.mode).toBe('markdown');
    expect(parseTabInfo({ path: 'a.md' })).toBeNull();
  });

  it('drops tabs without an id and second copies of an id', () => {
    const s = parseTabState({ tabs: [tab('a'), { title: 'x' }, tab('b'), tab('a')], activeTabId: 'b' });
    expect(s.tabs.map((t) => t.tabId)).toEqual(['a', 'b']);
    expect(s.activeTabId).toBe('b');
  });

  it('takes the active tab from the flags when activeTabId is wrong', () => {
    expect(parseTabState({ tabs: [tab('a'), tab('b', { active: true })], activeTabId: 'zz' }).activeTabId).toBe('b');
    expect(parseTabState({ tabs: [tab('a')] }).activeTabId).toBeNull();
  });
});

describe('TabModel: the web layer owns the order (19.4)', () => {
  const ids = (m: TabModel) => m.list().map((t) => t.tabId);

  it('takes the first order from the Shell', () => {
    const m = new TabModel();
    m.apply({ tabs: [tab('a'), tab('b'), tab('c')], activeTabId: 'b' });
    expect(ids(m)).toEqual(['a', 'b', 'c']);
    expect(m.list().map((t) => t.active)).toEqual([false, true, false]);
  });

  it('keeps its own order when the Shell sends another one', () => {
    const m = new TabModel();
    m.apply({ tabs: [tab('a'), tab('b'), tab('c')], activeTabId: 'a' });
    expect(m.move('c', 0)).toBe(true);
    m.apply({ tabs: [tab('a', { dirty: true }), tab('b'), tab('c')], activeTabId: 'a' });
    expect(ids(m)).toEqual(['c', 'a', 'b']);
    expect(m.get('a')?.dirty).toBe(true);
  });

  it('puts a new tab after its left neighbor in the list of the Shell', () => {
    const m = new TabModel();
    m.apply({ tabs: [tab('a'), tab('b'), tab('c')], activeTabId: 'a' });
    m.move('a', 2); // b c a
    m.apply({ tabs: [tab('a'), tab('n'), tab('b'), tab('c')], activeTabId: 'n' });
    expect(ids(m)).toEqual(['b', 'c', 'a', 'n']);
    m.apply({ tabs: [tab('f'), tab('a'), tab('n'), tab('b'), tab('c')], activeTabId: 'n' });
    expect(ids(m)).toEqual(['f', 'b', 'c', 'a', 'n']);
  });

  it('drops a closed tab and picks the first tab when the active tab goes', () => {
    const m = new TabModel();
    m.apply({ tabs: [tab('a'), tab('b')], activeTabId: 'b' });
    m.apply({ tabs: [tab('a')], activeTabId: null });
    expect(ids(m)).toEqual(['a']);
    expect(m.activeTabId).toBe('a');
    m.apply({ tabs: [], activeTabId: null });
    expect(m.activeTabId).toBeNull();
    expect(m.size).toBe(0);
  });

  it('keeps its active tab when the Shell sends no active tab', () => {
    const m = new TabModel();
    m.apply({ tabs: [tab('a'), tab('b')], activeTabId: 'a' });
    m.activate('b');
    m.apply({ tabs: [tab('a'), tab('b')], activeTabId: null });
    expect(m.activeTabId).toBe('b');
  });

  it('moves and activates, and reports the tabOrder params', () => {
    const m = new TabModel();
    m.apply({ tabs: [tab('a'), tab('b'), tab('c')], activeTabId: 'a' });
    expect(m.move('a', 99)).toBe(true);
    expect(m.move('a', 2)).toBe(false);
    expect(m.move('zz', 0)).toBe(false);
    expect(m.activate('c')).toBe(true);
    expect(m.activate('c')).toBe(false);
    expect(m.activate('zz')).toBe(false);
    expect(m.orderParams()).toEqual({ order: ['b', 'c', 'a'], activeTabId: 'c' });
  });

  it('finds the next and the previous tab round the ends (Ctrl+Tab)', () => {
    const m = new TabModel();
    expect(m.neighbor(1)).toBeNull();
    m.apply({ tabs: [tab('a'), tab('b'), tab('c')], activeTabId: 'c' });
    expect(m.neighbor(1)).toBe('a');
    expect(m.neighbor(-1)).toBe('b');
    m.activate('a');
    expect(m.neighbor(-1)).toBe('c');
  });
});

describe('TabModel: a tabState that the Shell sent before it read the tabOrder of the page', () => {
  const ids = (m: TabModel) => m.list().map((t) => t.tabId);
  const two = (left: string[], right: string[], showing: [string, string]): PaneNode => ({
    type: 'split',
    id: 's',
    dir: 'row',
    sizes: [0.5, 0.5],
    children: [
      { type: 'pane', id: 'p1', tabIds: left, showing: showing[0] },
      { type: 'pane', id: 'p2', tabIds: right, showing: showing[1] },
    ],
  });

  it('keeps the reported order in each pane and the reported active tab until the Shell answers', () => {
    const m = new TabModel();
    m.apply({ tabs: [tab('a'), tab('b'), tab('c'), tab('d')], activeTabId: 'a', layout: two(['a', 'b', 'c'], ['d'], ['a', 'd']) });
    m.move('c', 0);
    m.activate('b');
    expect(m.orderSent()).toEqual({ order: ['c', 'a', 'b', 'd'], activeTabId: 'b' });
    // The old state, sent before the Shell read the order, with a new tab, a closed tab and a changed title.
    m.apply({ tabs: [tab('a'), tab('b', { title: 'B2' }), tab('c'), tab('n')], activeTabId: 'a', layout: two(['a', 'b', 'c'], ['n'], ['a', 'n']) });
    expect(ids(m)).toEqual(['c', 'a', 'b', 'n']);
    expect(m.activeTabId).toBe('b');
    expect(m.tabsOfPane('p1').find((t) => t.active)?.tabId).toBe('b');
    expect(m.get('b')?.title).toBe('B2');
    m.orderAnswered();
    // After the answer, the Shell's state applies as it is.
    m.apply({ tabs: [tab('a'), tab('b'), tab('c'), tab('n')], activeTabId: 'n', layout: two(['b', 'c', 'a'], ['n'], ['b', 'n']) });
    expect(ids(m)).toEqual(['b', 'c', 'a', 'n']);
    expect(m.activeTabId).toBe('n');
  });

  it('keeps the reported active tab with no pane tree, and a new tab keeps its place', () => {
    const m = new TabModel();
    m.apply({ tabs: [tab('a'), tab('b')], activeTabId: 'a' });
    m.activate('b');
    m.orderSent();
    m.apply({ tabs: [tab('a'), tab('n'), tab('b')], activeTabId: 'a' });
    expect(ids(m)).toEqual(['a', 'n', 'b']);
    expect(m.activeTabId).toBe('b');
  });

  it('waits for the answer to the last of several reports', () => {
    const m = new TabModel();
    m.apply({ tabs: [tab('a'), tab('b'), tab('c')], activeTabId: 'a' });
    m.activate('b');
    m.orderSent();
    m.activate('c');
    m.orderSent();
    m.orderAnswered();
    m.apply({ tabs: [tab('a'), tab('b'), tab('c')], activeTabId: 'a' });
    expect(m.activeTabId).toBe('c');
    m.orderAnswered();
    m.apply({ tabs: [tab('a'), tab('b'), tab('c')], activeTabId: 'a' });
    expect(m.activeTabId).toBe('a');
  });

  it('lets the reported active tab go when the Shell closed it', () => {
    const m = new TabModel();
    m.apply({ tabs: [tab('a'), tab('b')], activeTabId: 'a' });
    m.activate('b');
    m.orderSent();
    m.apply({ tabs: [tab('a')], activeTabId: 'a' });
    expect(ids(m)).toEqual(['a']);
    expect(m.activeTabId).toBe('a');
  });
});

describe('updateState (18.8, 19.5)', () => {
  it('reads a state and clamps the progress', () => {
    expect(
      parseUpdateState({ mode: 'notify', state: 'downloading', current: '0.2.0', version: '0.3.0', progress: 1.4, canInstall: true, lastCheck: null }),
    ).toEqual({
      mode: 'notify',
      state: 'downloading',
      current: '0.2.0',
      version: '0.3.0',
      notes: null,
      notesDe: null,
      progress: 1,
      error: null,
      errorCode: null,
      lastCheck: null,
      canInstall: true,
      downloadUrl: null,
    });
  });

  it('reads the English and the German release notes (notes and notesDe, 18.8)', () => {
    expect(parseUpdateState({ state: 'available', notes: '- **New.** One.', notesDe: '- **Neu.** Eins.' })).toMatchObject({ notes: '- **New.** One.', notesDe: '- **Neu.** Eins.' });
    expect(parseUpdateState({ state: 'available', notes: 'x', notesDe: 7 })?.notesDe).toBeNull();
  });

  it('keeps mode null before the first-start question, and reads canInstall false', () => {
    const s = parseUpdateState({ mode: null, state: 'available', canInstall: false, downloadUrl: 'https://zettelblock.app/download' });
    expect(s).toMatchObject({ mode: null, canInstall: false, downloadUrl: 'https://zettelblock.app/download' });
  });

  it('refuses an unknown state', () => {
    expect(parseUpdateState({ state: 'installing' })).toBeNull();
  });
});
