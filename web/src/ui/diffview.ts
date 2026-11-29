// The diff of two texts as lines (ARCHITECTURE.md 3.5): added and removed lines coloured, and the unchanged stretches
// between them shortened to a gap. The History list shows a round with it, and other dialogs show a change of a file.
// It keeps the class names of the History list, where it first appeared.
import { diffLines } from '../outside';
import { h } from '../widgets/dom';
import './diffview.css';
import { t } from '../i18n';

/** The diff from `before` to `after`, under `heading` if there is one. `label` names the region for a screen reader. */
export function diffView(before: string, after: string, heading: string | null, label: string): HTMLElement {
  const lines = diffLines(before, after);
  return h(
    'div',
    { class: 'zb-history-diff', role: 'region', 'aria-label': label, tabindex: 0 },
    heading === null ? null : h('div', { class: 'zb-history-diff-head' }, heading),
    lines.length
      ? h(
          'pre',
          { class: 'zb-history-lines' },
          lines.map((l) =>
            l === null
              ? h('span', { class: 'zb-history-gap' }, '…\n')
              : h('span', { class: l.kind === '+' ? 'is-add' : l.kind === '-' ? 'is-del' : 'is-same' }, `${l.kind} ${l.text}\n`),
          ),
        )
      : h('p', { class: 'zb-history-empty' }, t('ui.history.only_spaces_or_line_ends')),
  );
}
