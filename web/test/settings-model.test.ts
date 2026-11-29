import { describe, expect, it } from 'vitest';
import {
  changedActions,
  checkChord,
  chordCaps,
  fileTypesMatchModes,
  KEY_ACTIONS,
  keyActionMatches,
  leafDefault,
  leafRowVisible,
  leafShown,
  readSettings,
  updateDot,
  zoomPercent,
} from '../src/ui/settings/model';
import { parseUpdateState } from '../src/ui/state';

const defaults = () => Object.fromEntries(KEY_ACTIONS.map((a) => [a.name, a.defaultChord]));

describe('readSettings (11.6)', () => {
  it('reads settings without the updater and title bar fields', () => {
    const s = readSettings({
      mode: 'dark',
      name: 'moos',
      colors: { links: 'blue', headings: null },
      zoom: 1.2,
      spellcheck: { enabled: false, languages: ['en-US', 'de-DE'], words: ['Zettelblock'] },
      showLogo: true,
      contentWidth: 820,
      keymap: { ...defaults(), closeTab: 'ctrl+alt+w', find: null },
      newSheet: { location: 'fixedFolder', folder: 'C:\\Notes' },
    });
    expect(s).toMatchObject({
      mode: 'dark',
      name: 'moos',
      zoom: 1.2,
      spellcheck: { enabled: false, languages: ['en-US', 'de-DE'], words: ['Zettelblock'] },
      showLogo: true,
      contentWidth: 820,
      newSheet: { location: 'fixedFolder', folder: 'C:\\Notes' },
    });
    // flash: the highlight on agent changes (3.5), Theme (null) when the Shell does not send it.
    expect(s.colors).toEqual({ links: 'blue', headings: null, bold: null, italic: null, highlight: null, code: null, flash: null });
    expect(s.keymap.closeTab).toBe('ctrl+alt+w');
    expect(s.keymap.find).toBeNull();
    // A Shell without an updater or a title bar setting: those fields stay out.
    expect('updateMode' in s).toBe(false);
    expect('systemTitleBar' in s).toBe(false);
  });

  it('fills defaults for a missing or broken settings object', () => {
    const s = readSettings({ mode: 'blue', zoom: 'big', spellcheck: true, newSheet: { location: 'desk' } });
    expect(s.mode).toBe('system');
    expect(s.zoom).toBe(1);
    expect(s.spellcheck.enabled).toBe(true);
    // Only a missing or unknown location means "ask each time" for a new file.
    expect(s.newSheet).toEqual({ location: 'ask', folder: null });
    expect(s.keymap).toEqual(defaults());
    expect(s.showLogo).toBeNull();
  });

  it('keeps a location that the user chose', () => {
    expect(readSettings({ newSheet: { location: 'currentFolder' } }).newSheet.location).toBe('currentFolder');
    expect(readSettings({ newSheet: { location: 'fixedFolder', folder: 'C:/Notes' } }).newSheet).toEqual({ location: 'fixedFolder', folder: 'C:/Notes' });
    expect(readSettings({}).newSheet.location).toBe('ask');
  });

  it('keeps updateMode null before the first-start question and reads systemTitleBar', () => {
    expect(readSettings({ updateMode: null, systemTitleBar: true })).toMatchObject({ updateMode: null, systemTitleBar: true });
    expect(readSettings({ updateMode: 'notify' }).updateMode).toBe('notify');
  });
});

describe('the leaf (19.2)', () => {
  it('hides the row on macOS and with the Linux system title bar', () => {
    expect(leafRowVisible('windows', 'custom')).toBe(true);
    expect(leafRowVisible('macos', 'custom')).toBe(false);
    expect(leafRowVisible('linux', 'custom')).toBe(true);
    expect(leafRowVisible('linux', 'system')).toBe(false);
  });

  it('follows the system default while showLogo is null', () => {
    expect(leafDefault('windows', 'windows')).toBe(true);
    expect(leafDefault('macos', null)).toBe(false);
    expect(leafDefault('linux', 'yaru')).toBe(false);
    expect(leafDefault('linux', 'breeze')).toBe(true);
    expect(leafDefault('linux', 'neutral')).toBe(true);
    expect(leafShown(null, 'linux', 'yaru', 'custom')).toBe(false);
    expect(leafShown(true, 'linux', 'yaru', 'custom')).toBe(true);
    expect(leafShown(true, 'linux', 'yaru', 'system')).toBe(false);
    expect(leafShown(true, 'macos', null, 'custom')).toBe(false);
  });
});

describe('editor values', () => {
  it('turns the zoom factor into a percent step', () => {
    expect(zoomPercent(1)).toBe(100);
    expect(zoomPercent(1.24)).toBe(120);
    expect(zoomPercent(0.3)).toBe(50);
    expect(zoomPercent(3)).toBe(200);
  });
});

describe('keyboard (13.1, 13.2)', () => {
  it('finds a conflict with the action that has the chord', () => {
    expect(checkChord(defaults(), 'saveAs', 'ctrl+w')).toEqual({ kind: 'conflict', other: 'closeTab', otherLabel: 'Close tab' });
    expect(checkChord(defaults(), 'saveAs', 'ctrl+alt+s')).toEqual({ kind: 'ok' });
    expect(checkChord(defaults(), 'save', 'ctrl+s')).toEqual({ kind: 'same' });
    expect(checkChord(defaults(), 'save', 'ctrl+3')).toEqual({ kind: 'fixed' });
  });

  it('lists the actions that differ from the default', () => {
    expect(changedActions(defaults())).toEqual([]);
    expect(changedActions({ ...defaults(), find: null, save: 'ctrl+alt+s' })).toEqual(['save', 'find']);
  });

  it('shows chords as key caps', () => {
    expect(chordCaps('ctrl+shift+s')).toEqual(['Ctrl', 'Shift', 'S']);
    expect(chordCaps('ctrl+alt+arrowleft')).toEqual(['Ctrl', 'Alt', 'Left']);
    expect(chordCaps('ctrl+comma')).toEqual(['Ctrl', ',']);
    expect(chordCaps('ctrl+plus')).toEqual(['Ctrl', '+']);
    expect(chordCaps('f5')).toEqual(['F5']);
    expect(chordCaps(null)).toEqual([]);
  });

  it('keeps the same action list as the defaults of the editor keymap', () => {
    expect(KEY_ACTIONS.map((a) => a.name)).toContain('settings');
    // No two actions share a default chord. Actions with no default chord (null) do not count.
    const chords = KEY_ACTIONS.map((a) => a.defaultChord).filter((c) => c !== null);
    expect(new Set(chords).size).toBe(chords.length);
    expect(KEY_ACTIONS.filter((a) => a.defaultChord === null).map((a) => a.name)).toEqual(['agentHistory', 'toggleLineNumbers', 'toggleWordCount']);
  });
});

describe('files and updates', () => {
  it('lists each file type with the default view of modes.ts (17.2)', () => {
    expect(fileTypesMatchModes()).toBe(true);
  });

  it('reads the error code of an update state, and drops an unknown one', () => {
    expect(parseUpdateState({ state: 'error', error: 'x', errorCode: 'badSignature' })?.errorCode).toBe('badSignature');
    expect(parseUpdateState({ state: 'error', error: 'x', errorCode: 'somethingNew' })?.errorCode).toBeNull();
    expect(parseUpdateState({ state: 'error', error: 'x' })?.errorCode).toBeNull();
  });

  it('shows the update dot for available, downloading and ready only', () => {
    expect(updateDot(null)).toBe(false);
    expect(updateDot(parseUpdateState({ state: 'available' }))).toBe(true);
    expect(updateDot(parseUpdateState({ state: 'ready' }))).toBe(true);
    expect(updateDot(parseUpdateState({ state: 'downloading' }))).toBe(true);
    expect(updateDot(parseUpdateState({ state: 'checking' }))).toBe(false);
    expect(updateDot(parseUpdateState({ state: 'error' }))).toBe(false);
  });
});

describe('the filter of Settings, Shortcuts (13.1)', () => {
  it('finds an action by its name or by its chord, without case or spaces', () => {
    expect(keyActionMatches('Bold', 'ctrl+b', 'bold')).toBe(true);
    expect(keyActionMatches('Bold', 'ctrl+b', 'ctrl+b')).toBe(true);
    expect(keyActionMatches('Bold', 'ctrl+b', 'Ctrl + B')).toBe(true);
    expect(keyActionMatches('Quote', 'ctrl+shift+period', 'ctrl+shift+.')).toBe(true);
    expect(keyActionMatches('Heading 2', 'ctrl+shift+2', 'heading')).toBe(true);
  });

  it('shows all with an empty filter, and nothing that does not match', () => {
    expect(keyActionMatches('Bold', 'ctrl+b', '  ')).toBe(true);
    expect(keyActionMatches('Bold', 'ctrl+b', 'italic')).toBe(false);
    expect(keyActionMatches('Agent history', null, 'ctrl')).toBe(false);
  });
});
