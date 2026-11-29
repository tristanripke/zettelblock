// The clockLocaleCheck group of the test page: npm run harness -- --only clockLocaleCheck.
import { EditorView } from '@codemirror/view';
import { PRESET } from '../env';
import { fakeSettings } from '../shell/state';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';
import { send } from '../shell/transport';

/**
 * The Shell reports the system's locale in its `host` message, and the times of the edit bar follow it
 * (ARCHITECTURE.md 20.2). With the UI in English, a British region gives the 12-hour clock in its own form
 * ("07:42 pm"), an American one "07:42 PM", and a German region the 24-hour clock ("19:42"). The time of each change
 * is fixed at 19:42 while the change is made, so the result does not depend on the hour of the run.
 */
export async function clockLocaleCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  type DocLike = { view: EditorView; text: string; applyText(text: string, kind: 'agent'): void };
  const zb = (window as unknown as { zettelblock: { active(): DocLike | undefined; shellCall(m: string, p: unknown): Promise<unknown> } }).zettelblock;
  const host = (locale: string | null) =>
    send({ type: 'host', platform: PRESET.platform, version: '0.1.0', fileUrlBase: PRESET.fileUrlBase, instance: 'harness', ...(locale ? { locale } : {}) });
  const evening = new Date(2026, 10, 12, 19, 42).getTime();
  const realNow = Date.now;
  const language = fakeSettings.language;
  const cases: [string, RegExp, string][] = [
    ['en-GB', /^07:42\s?pm$/, '12 hours, "pm"'],
    ['en-US', /^07:42\s?PM$/, '12 hours, "PM"'],
    ['de-DE', /^19:42$/, '24 hours'],
  ];
  try {
    await zb.shellCall('updateSettings', { language: 'en' });
    for (const [locale, want, form] of cases) {
      host(locale);
      await settle(() => document.documentElement.lang === 'en');
      const id = `clock-${locale}-${Date.now() % 100000}`;
      openDoc(id, 'First line.\n\nSecond line.\n', `C:\\Clock\\${id}.md`);
      showDoc(id);
      await settle(() => zb.active()?.view.dom.closest(`.zb-view[data-doc-id="${id}"]`) !== null && zb.active()?.text === 'First line.\n\nSecond line.\n');
      const d = zb.active()!;
      Date.now = () => evening;
      try {
        d.applyText(d.text.replace('Second', 'Changed'), 'agent');
      } finally {
        Date.now = realNow;
      }
      const bar = () => d.view.dom.querySelector<HTMLElement>('.zb-agentbar');
      await settle(() => !!bar()?.textContent?.includes(':42'));
      const text = bar()?.textContent ?? '';
      // The time and the AM or PM after it, if there is one.
      const time = text.match(/\d\d?:\d\d(\s?[ap]\.?m\.?)?/i)?.[0] ?? 'none';
      check(want.test(time), `system locale ${locale}, the UI in English: the edit bar gives a change at 19:42 in ${form} (${time})`);
      closeDoc(id);
      await settle();
    }
  } finally {
    Date.now = realNow;
    host(null);
    await zb.shellCall('updateSettings', { language: language ?? 'system' });
    await settle();
  }
  return out;
}
