// @vitest-environment happy-dom
// The Settings popup (ui/settings/modal.ts): how its views of About end. The license view and the third-party
// licenses view share one reading area, and each view must name itself, whatever ended the view before it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../src/i18n';

// The license file sits outside web/, where the test loader reads no raw file. A short text stands in for it.
vi.mock('../src/ui/settings/license', () => ({ LICENSE_TEXT: '# MIT License\n\nPermission is hereby granted.' }));

// What's new reads the release notes from outside web/ too. About only asks whether the build has notes.
vi.mock('../src/ui/whatsnew', () => ({ hasWhatsNew: () => false, openWhatsNew: () => undefined }));

// The popup asks the Shell for the third-party licenses. The stand-in answers at once.
vi.mock('../src/ui/store', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/ui/store')>();
  const shellCall = (method: string) =>
    method === 'readNotices' ? Promise.resolve({ text: '# Third-party licenses\n\nA part, MIT.' }) : Promise.reject({ code: 'failed', message: `no ${method}` });
  return { ...real, shellCall };
});

const { setSettings } = await import('../src/ui/store');
const { SettingsModal } = await import('../src/ui/settings/modal');

const flush = () => new Promise((r) => setTimeout(r, 0));
const click = (fk: string) => document.querySelector<HTMLElement>(`[data-fk="${fk}"]`)!.click();
const readingName = () => document.querySelector('.zb-settings-notices-text')?.getAttribute('aria-label') ?? null;
const esc = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

describe('the reading views of About', () => {
  let modal: InstanceType<typeof SettingsModal>;

  beforeEach(async () => {
    document.body.replaceChildren();
    setSettings({ mode: 'system', name: 'blatt' });
    modal = new SettingsModal({ onClose: () => undefined });
    await modal.open('about');
  });

  it('name themselves', async () => {
    click('license-view');
    expect(readingName()).toBe(t('settings.sections.license'));
    click('notices-back');
    click('notices');
    await flush();
    expect(readingName()).toBe(t('settings.sections.third_party_licenses'));
  });

  it('name themselves after Esc ended the license view', async () => {
    click('license-view');
    esc();
    expect(readingName()).toBeNull();
    click('notices');
    await flush();
    expect(readingName()).toBe(t('settings.sections.third_party_licenses'));
  });

  it('name themselves after a change of section ended the license view', async () => {
    click('license-view');
    document.querySelector<HTMLElement>('[data-section="editor"]')!.click();
    document.querySelector<HTMLElement>('[data-section="about"]')!.click();
    expect(readingName()).toBeNull();
    click('notices');
    await flush();
    expect(readingName()).toBe(t('settings.sections.third_party_licenses'));
  });
});
