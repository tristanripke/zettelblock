// The recordingRowCheck group of the test page: npm run harness -- --only recordingRowCheck.
import { $ } from '../kit';
import { settle } from '../shell/tabs';
import { openSettings } from '../shell/window';

/**
 * The recording row of the Keyboard section, where the hint must not cover the label.
 * Start recording on "New tab" and check that the label, the keys, the buttons, and the hint
 * do not overlap, at the normal popup width and in a narrow popup.
 */
export async function recordingRowCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const overlap = (a: DOMRect, b: DOMRect) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  openSettings('keyboard');
  await settle(() => !!document.querySelector('[data-fk="key:newTab:change"]'));
  const dialog = document.querySelector<HTMLElement>('.zb-settings-dialog');
  for (const width of [720, 440]) {
    if (dialog) dialog.style.width = `${width}px`;
    document.querySelector<HTMLButtonElement>('[data-fk="key:newTab:change"]')?.click();
    await settle(() => !!document.querySelector('[data-row="key:newTab"] .zb-settings-recording'));
    const row = document.querySelector<HTMLElement>('[data-row="key:newTab"]');
    const label = row?.querySelector('.zb-settings-key-label')?.getBoundingClientRect();
    const keys = row?.querySelector('.zb-settings-key-current')?.getBoundingClientRect();
    const buttons = row?.querySelector('.zb-settings-key-buttons')?.getBoundingClientRect();
    const hint = row?.querySelector('.zb-settings-recording')?.getBoundingClientRect();
    if (!label || !keys || !buttons || !hint) {
      check(false, `${width} px: the recording row has a label, keys, buttons, and a hint`);
      continue;
    }
    check(!overlap(label, hint) && !overlap(keys, hint) && !overlap(buttons, hint), `${width} px: the hint covers nothing`);
    check(!overlap(label, keys) && !overlap(label, buttons), `${width} px: the label keeps its own room`);
    check(hint.top >= Math.max(label.bottom, buttons.bottom) - 0.5, `${width} px: the hint sits under the row`);
    // Esc ends the recording and keeps the popup open.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    await settle(() => !document.querySelector('[data-row="key:newTab"] .zb-settings-recording'));
  }
  if (dialog) dialog.style.width = '';
  // Close the popup: an open settings popup takes every key, so later checks would get no tab chords.
  const zb = (window as unknown as { zettelblock: { settings: { isOpen: boolean; toggle(): void } } }).zettelblock;
  if (zb.settings.isOpen) zb.settings.toggle();
  $('shell-test').textContent = out.join('\n');
  return out;
}
