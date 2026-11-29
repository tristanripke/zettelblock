import { describe, expect, it } from 'vitest';
import { dialogView, parseDialog } from '../src/ui/dialogmodel';

describe('web dialogs (19.6)', () => {
  it('reads each kind of the Shell', () => {
    expect(parseDialog({ dialogId: 1, kind: 'unsavedClose', name: 'Untitled 2' })).toEqual({ dialogId: 1, spec: { kind: 'unsavedClose', name: 'Untitled 2' } });
    expect(parseDialog({ dialogId: 'd2', kind: 'deletedOnDisk', name: 'plan.md' })?.spec.kind).toBe('deletedOnDisk');
    expect(parseDialog({ dialogId: 3, kind: 'saveFailed', path: 'C:\\notes\\plan.md' })?.spec).toEqual({
      kind: 'saveFailed',
      path: 'C:\\notes\\plan.md',
      error: 'The write failed.',
    });
    expect(parseDialog({ dialogId: 4, kind: 'message', text: 'The disk is full.' })?.spec).toEqual({
      kind: 'message',
      level: 'error',
      title: 'Zettelblock',
      text: 'The disk is full.',
    });
  });

  it('refuses a message without an id, a name, or a known kind', () => {
    expect(parseDialog({ kind: 'unsavedClose', name: 'a' })).toBeNull();
    expect(parseDialog({ dialogId: 1, kind: 'unsavedClose' })).toBeNull();
    expect(parseDialog({ dialogId: 1, kind: 'unsavedQuit', names: [] })).toBeNull();
    expect(parseDialog({ dialogId: 1, kind: 'unknown' })).toBeNull();
    expect(parseDialog({ dialogId: 1, kind: 'message', text: '  ' })).toBeNull();
  });

  it('uses the texts of the save, deleted and save failed questions', () => {
    const v = dialogView({ kind: 'unsavedClose', name: 'Untitled 2' }, 'windows');
    expect([v.title, v.text]).toEqual(['Save changes?', 'Do you want to save Untitled 2?']);
    expect(dialogView({ kind: 'deletedOnDisk', name: 'plan.md' }, 'windows').text).toBe('plan.md was deleted on disk. Save it again?');
    expect(dialogView({ kind: 'saveFailed', path: '/n/p.md', error: 'Access denied.' }, 'linux').text).toBe('/n/p.md\nAccess denied.\n\nSave it somewhere else?');
  });

  it('asks once before the window closes with untitled tabs', () => {
    expect(parseDialog({ dialogId: 'd3', kind: 'unsavedQuit', names: ['Untitled 1', 'Untitled 2'] })?.spec).toEqual({ kind: 'unsavedQuit', names: ['Untitled 1', 'Untitled 2'] });
    const many = dialogView({ kind: 'unsavedQuit', names: ['Untitled 1', 'Untitled 2'] }, 'windows');
    expect([many.text, many.buttons.map((b) => b.label)]).toEqual(['Do you want to save these sheets?\n\nUntitled 1\nUntitled 2', ['Save all', "Don't save", 'Cancel']]);
    expect(dialogView({ kind: 'unsavedQuit', names: ['Untitled 1'] }, 'windows').buttons[0].label).toBe('Save');
  });

  it('puts the main answer first on Windows and last on macOS and Linux', () => {
    const labels = (p: 'windows' | 'macos' | 'linux') => dialogView({ kind: 'unsavedClose', name: 'a' }, p).buttons.map((b) => b.label);
    expect(labels('windows')).toEqual(['Save', "Don't save", 'Cancel']);
    expect(labels('macos')).toEqual(['Cancel', "Don't save", 'Save']);
    expect(labels('linux')).toEqual(['Cancel', "Don't save", 'Save']);
  });

  it('cancels a question with Esc and confirms a message', () => {
    expect(dialogView({ kind: 'unsavedClose', name: 'a' }, 'windows').cancel).toBe('cancel');
    const m = dialogView({ kind: 'message', level: 'info', title: 'Saved', text: 'Done.' }, 'windows');
    expect([m.cancel, m.buttons.map((b) => b.choice)]).toEqual(['ok', ['ok']]);
  });
});
