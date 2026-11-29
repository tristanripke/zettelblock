// @vitest-environment happy-dom
// The update choices (ARCHITECTURE.md 18.8, 19.5): the one place that picks their texts for the first-start card and
// Settings, and the choice that shows for a stored mode. A copy that cannot install updates itself shows only Notify
// and Manual, and a stored Automatic shows as Notify there without being rewritten. The first-start card follows the
// update state also when it arrives after the card.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLanguage, t } from '../src/i18n';
import { shownUpdateMode, updateChoices } from '../src/ui/settings/model';

const calls: [string, unknown][] = [];
vi.mock('../src/ui/store', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/ui/store')>();
  return {
    ...real,
    shellCall: (method: string, params?: unknown) => {
      calls.push([method, params]);
      return Promise.resolve({ updateMode: (params as { updateMode?: string } | undefined)?.updateMode ?? null });
    },
  };
});

const store = await import('../src/ui/store');
const { FirstStartBar } = await import('../src/ui/firststart');

const installs = { canInstall: true };
const cannot = { canInstall: false };

afterEach(() => {
  setLanguage('en');
  calls.length = 0;
  store.ui.update = null;
  document.body.replaceChildren();
});

describe('the update choices', () => {
  it('are all three with their texts on a copy that installs updates, and without an update state', () => {
    for (const update of [installs, null]) {
      expect(updateChoices(update)).toEqual([
        { value: 'automatic', label: t('settings.model.automatically_check_for_updates_online'), help: t('settings.sections.zettelblock_checks_at_start_and') },
        { value: 'notify', label: t('settings.model.notify_me_when_there_is'), help: t('settings.sections.zettelblock_checks_at_start_and_2') },
        { value: 'manual', label: t('settings.model.manually_check_for_updates_online'), help: t('settings.sections.zettelblock_goes_online_only_when') },
      ]);
    }
  });

  it('are Notify and Manual on a copy that cannot install updates, and Notify says where the new version is', () => {
    expect(updateChoices(cannot)).toEqual([
      { value: 'notify', label: t('settings.model.notify_me_when_there_is'), help: t('settings.sections.zettelblock_checks_at_start_and_2_noinstall') },
      { value: 'manual', label: t('settings.model.manually_check_for_updates_online'), help: t('settings.sections.zettelblock_goes_online_only_when') },
    ]);
    expect(t('settings.sections.zettelblock_checks_at_start_and_2_noinstall')).toMatch(/zettelblock\.app/);
    setLanguage('de');
    expect(t('settings.sections.zettelblock_checks_at_start_and_2_noinstall')).toMatch(/zettelblock\.app/);
  });

  it('show a stored Automatic as Notify only on a copy that cannot install, and every other mode as it is', () => {
    expect(shownUpdateMode('automatic', cannot)).toBe('notify');
    expect(shownUpdateMode('automatic', installs)).toBe('automatic');
    expect(shownUpdateMode('automatic', null)).toBe('automatic');
    for (const update of [installs, cannot, null]) {
      expect(shownUpdateMode('notify', update)).toBe('notify');
      expect(shownUpdateMode('manual', update)).toBe('manual');
      expect(shownUpdateMode(null, update)).toBeNull();
    }
    // The portable zip stored Notify at its first start, and a copy that installs keeps Notify.
    expect(shownUpdateMode('notify', installs)).toBe('notify');
  });
});

describe('the first-start card', () => {
  const mount = () => {
    const container = document.body.appendChild(document.createElement('main'));
    return new FirstStartBar({ container, onClose: () => undefined });
  };
  const radios = (card: InstanceType<typeof FirstStartBar>) =>
    [...card.el.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((r) => `${r.value}${r.checked ? '*' : ''}`);
  const state = (u: { canInstall: boolean }) => store.onUpdateState({ type: 'updateState', state: 'idle', ...u });
  const unanswered = () => store.setSettings({ updateMode: null });
  const confirm = async (card: InstanceType<typeof FirstStartBar>) => {
    card.el.querySelector<HTMLButtonElement>('[data-fk="fs:confirm"]')!.click();
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0));
    return calls[0];
  };

  it('preselects Automatic of three on a copy that installs updates, and stores it', async () => {
    const card = mount();
    state(installs);
    unanswered();
    expect(radios(card)).toEqual(['automatic*', 'notify', 'manual']);
    expect(await confirm(card)).toEqual(['updateSettings', { updateMode: 'automatic' }]);
  });

  it('preselects Notify of two on a copy that cannot install, when the update state comes first, and stores it', async () => {
    const card = mount();
    state(cannot);
    unanswered();
    expect(radios(card)).toEqual(['notify*', 'manual']);
    expect(await confirm(card)).toEqual(['updateSettings', { updateMode: 'notify' }]);
  });

  it('draws again when the update state comes after the card', async () => {
    const card = mount();
    unanswered();
    expect(radios(card)).toEqual(['automatic*', 'notify', 'manual']);
    state(cannot);
    expect(radios(card)).toEqual(['notify*', 'manual']);
    expect(await confirm(card)).toEqual(['updateSettings', { updateMode: 'notify' }]);
  });

  it('turns a picked Automatic into Notify, with the focus, when the update state says the copy cannot install', async () => {
    const card = mount();
    unanswered();
    const automatic = card.el.querySelector<HTMLInputElement>('[data-fk="fs:automatic"]')!;
    automatic.checked = true;
    automatic.dispatchEvent(new Event('change'));
    automatic.focus();
    state(cannot);
    expect(radios(card)).toEqual(['notify*', 'manual']);
    expect((document.activeElement as HTMLElement | null)?.dataset.fk).toBe('fs:notify');
    expect(await confirm(card)).toEqual(['updateSettings', { updateMode: 'notify' }]);
  });

  it('keeps a choice the user made when the update state comes after it', async () => {
    const card = mount();
    unanswered();
    const manual = card.el.querySelector<HTMLInputElement>('[data-fk="fs:manual"]')!;
    manual.checked = true;
    manual.dispatchEvent(new Event('change'));
    state(cannot);
    expect(radios(card)).toEqual(['notify', 'manual*']);
    expect(await confirm(card)).toEqual(['updateSettings', { updateMode: 'manual' }]);
  });
});
