// The historyLayoutCheck group of the test page: npm run harness -- --only historyLayoutCheck.
import { $ } from '../kit';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';
import { send } from '../shell/transport';

/**
 * Undo agent change and the History list (3.5): an agent edit, a user edit, Ctrl+Alt+Z and the redo,
 * a conflict, a change on disk, the user's Ctrl+Z, a restore, and the edit bar.
 */
/**
 * The History list with a long change, in German, once had its buttons below the dialog. The buttons stay inside the dialog. Only the diff and the
 * round list scroll. Run it at a large and a small window size.
 */
export async function historyLayoutCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as {
    zettelblock: { active(): { applyText(text: string, kind: 'agent'): void } | undefined; shellCall(m: string, p: Record<string, unknown>): Promise<unknown> };
  }).zettelblock;
  openDoc('hist-long', 'Start\n', null, 'markdown');
  showDoc('hist-long');
  await settle(() => !!document.querySelector('.zb-view.is-active[data-doc-id="hist-long"]'));
  const long = Array.from({ length: 400 }, (_, i) => `Line ${i} with a few words, so the change is long.`).join('\n');
  zb.active()?.applyText(long, 'agent');
  await settle();
  try {
    for (const lang of ['en', 'de'] as const) {
      await zb.shellCall('updateSettings', { language: lang });
      send({ type: 'command', action: 'agentHistory' });
      // The History list shows in this language, with its diff.
      await settle(() => document.documentElement.lang === lang && !!document.querySelector('.zb-history .zb-history-lines'));
      const dlg = document.querySelector<HTMLElement>('.zb-history');
      const d = dlg?.getBoundingClientRect();
      const buttons = [...(dlg?.querySelectorAll<HTMLElement>('.zb-history-actions button') ?? [])];
      const inside = !!d && buttons.length >= 2 && buttons.every((b) => {
        const r = b.getBoundingClientRect();
        return r.top >= d.top && r.bottom <= d.bottom && r.left >= d.left && r.right <= d.right && r.height > 0;
      });
      const lines = dlg?.querySelector<HTMLElement>('.zb-history-lines');
      const scrolls = !!lines && lines.scrollHeight > lines.clientHeight + 10;
      check(
        inside && scrolls && !!d && d.bottom <= innerHeight,
        `${lang}: both buttons stay inside the dialog, and the diff scrolls inside (${innerWidth}x${innerHeight}, buttons ${buttons.map((b) => b.textContent).join(' / ')})`,
      );
      dlg?.querySelector<HTMLButtonElement>('[data-fk="history:close"]')?.click();
      await settle(() => !document.querySelector('.zb-history'));
    }
  } finally {
    await zb.shellCall('updateSettings', { language: 'system' });
    closeDoc('hist-long');
    await settle(() => !document.querySelector('.zb-view[data-doc-id="hist-long"]'));
  }
  $('shell-test').textContent = out.join('\n');
  return out;
}
