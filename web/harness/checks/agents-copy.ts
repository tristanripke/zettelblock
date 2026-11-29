// The agentsCopyCheck group of the test page: npm run harness -- --only agentsCopyCheck.
import { $ } from '../kit';
import { settle } from '../shell/tabs';
import { openSettings } from '../shell/window';

/**
 * Settings, Agents, Other agents: both copy buttons in one row under the snippet, left aligned, each with its own
 * "Copied.", in English and German.
 */
export async function agentsCopyCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { settings: { isOpen: boolean; toggle(): void }; shellCall(m: string, p: Record<string, unknown>): Promise<unknown> } }).zettelblock;
  try {
    for (const lang of ['en', 'de'] as const) {
      await zb.shellCall('updateSettings', { language: lang });
      openSettings('agents');
      await settle(() => !!document.querySelector('[data-fk="copy:agents-md"]'));
      const block = document.querySelector<HTMLElement>('[data-fk="copy:agents-md"]');
      const skill = document.querySelector<HTMLElement>('[data-fk="copy:skill"]');
      const snippet = block?.closest('.zb-settings-copy-block')?.querySelector('pre');
      if (!block || !skill || !snippet) {
        check(false, `${lang}: both copy buttons and the snippet exist`);
        continue;
      }
      const a = block.getBoundingClientRect();
      const b = skill.getBoundingClientRect();
      const s = snippet.getBoundingClientRect();
      check(Math.abs(a.top - b.top) < 1 && b.left > a.right && b.left - a.right < 40, `${lang}: the two buttons sit side by side (gap ${(b.left - a.right).toFixed(0)} px)`);
      check(Math.abs(a.left - s.left) < 1 && a.top > s.bottom, `${lang}: the row starts at the left edge, under the snippet`);
      check(block.nextElementSibling?.classList.contains('zb-settings-copied') === true && skill.nextElementSibling?.classList.contains('zb-settings-copied') === true, `${lang}: each button has its own Copied. place`);
    }
  } finally {
    if (zb.settings.isOpen) zb.settings.toggle();
    await zb.shellCall('updateSettings', { language: 'system' });
  }
  $('shell-test').textContent = out.join('\n');
  return out;
}
