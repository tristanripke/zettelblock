// The dialogSizeCheck group of the test page: npm run harness -- --only dialogSizeCheck.
import { shellCall } from '../../src/ui/store';
import { TAURI } from '../env';
import { settle } from '../shell/tabs';
import { askDialog } from '../shell/window';

/**
 * The size of the web dialogs: each
 * kind is as wide as its buttons row or its text, between 320 and 486 px, in English and German. A long name wraps
 * inside the dialog, and the buttons stay on one line.
 */
export async function dialogSizeCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  if (!TAURI) return ['PASS the web dialogs need a Shell that asks for them: this preset has none'];
  const long = 'Ein sehr langer Dateiname für eine Besprechung im November mit allen Notizen und Entscheidungen.md';
  const specs = [
    { kind: 'unsavedClose', name: 'Untitled 2' },
    { kind: 'unsavedClose', name: long },
    { kind: 'unsavedQuit', names: ['Notes.md', 'List.md'] },
    { kind: 'deletedOnDisk', name: 'Notes.md' },
    { kind: 'saveFailed', path: 'C:/Data/Notes.md', error: 'Access denied' },
    { kind: 'message', level: 'error', title: 'Cannot save', text: 'The disk is full.' },
    { kind: 'message', level: 'info', title: 'Zettelblock', text: 'OK.' },
  ];
  const lineWidth = (el: Element | null) => {
    if (!el) return 0;
    const range = document.createRange();
    range.selectNodeContents(el);
    return Math.max(0, ...[...range.getClientRects()].map((r) => r.width));
  };
  for (const language of ['en', 'de'] as const) {
    await shellCall('updateSettings', { language });
    await settle(() => document.documentElement.lang === language);
    for (const spec of specs) {
      let answered = false;
      void askDialog(spec).then(() => (answered = true));
      // After the rise animation, which scales the dialog a little.
      await settle(() => {
        const open = document.querySelector<HTMLElement>('.zb-dialog');
        return !!open && open.getAnimations().length === 0;
      });
      const dlg = document.querySelector<HTMLElement>('.zb-dialog')!;
      const s = getComputedStyle(dlg);
      const box = dlg.getBoundingClientRect();
      const inner = box.width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) - parseFloat(s.borderLeftWidth) - parseFloat(s.borderRightWidth);
      const buttons = [...dlg.querySelectorAll<HTMLElement>('.zb-dialog-button')];
      const rects = buttons.map((b) => b.getBoundingClientRect());
      const row = rects.reduce((sum, r) => sum + r.width, 0) + 8 * Math.max(0, rects.length - 1);
      const content = Math.max(row, lineWidth(dlg.querySelector('.zb-dialog-title')), lineWidth(dlg.querySelector('.zb-dialog-text')));
      const oneLine = new Set(rects.map((r) => Math.round(r.top))).size === 1;
      // As wide as the content, or the minimum for a short one, or the maximum, where a long text wraps.
      const wraps = (dlg.querySelector('.zb-dialog-text')?.getClientRects().length ?? 0) > 0 && lineWidth(dlg.querySelector('.zb-dialog-text')) < inner - 1 && box.width >= 485.5;
      const fits = inner <= content + 1 || box.width <= 320.5 || wraps;
      const name = `${language} ${spec.kind}${spec.name === long ? ' (long name)' : ''}`;
      check(
        fits && box.width >= 319.5 && box.width <= 486.5 && oneLine && dlg.scrollWidth <= dlg.clientWidth && rects.every((r) => r.right <= box.right),
        `${name}: ${box.width.toFixed(0)} px wide for ${content.toFixed(0)} px of content, buttons on one line ${oneLine}`,
      );
      document.querySelector<HTMLButtonElement>('.zb-dialog-button:last-child')?.click();
      // The page has answered and closed the dialog.
      await settle(() => answered && !document.querySelector('.zb-dialog'));
    }
  }
  await shellCall('updateSettings', { language: 'system' });
  await settle();
  return out;
}
