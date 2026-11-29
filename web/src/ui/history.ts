// The History list of a tab (ARCHITECTURE.md 3.5): the rounds of changes by
// agents and on disk, each with its diff and a way back. Memory only.
import type { Doc } from '../doc';
import { clockTime, kindLabel } from '../editbar';
import { macKeys } from '../keys';
import { lineStats, type Round } from '../outside';
import { diffView } from './diffview';
import { h } from '../widgets/dom';
import './history.css';
import { t, tn } from '../i18n';

export interface HistoryOptions {
  /** Called after the popup closes. `restored` is the round whose earlier text came back. */
  onClose(doc: Doc, restored: Round | null): void;
}

export class HistoryPopup {
  private readonly backdrop: HTMLElement;
  private doc: Doc | null = null;
  private selected: number | null = null;
  private note: string | null = null;

  constructor(private readonly options: HistoryOptions) {
    this.backdrop = h('div', { class: 'zb-history-backdrop', hidden: true });
    this.backdrop.addEventListener('mousedown', (e) => {
      if (e.target === this.backdrop) this.close(null);
    });
    this.backdrop.addEventListener('keydown', (e) => this.onKey(e));
    document.body.appendChild(this.backdrop);
  }

  get isOpen(): boolean {
    return this.doc !== null;
  }

  /** Show the History list of a tab. `note` explains why it opened, for example a conflict. */
  open(doc: Doc, note: string | null = null) {
    this.doc = doc;
    this.note = note;
    const rounds = doc.history.rounds;
    this.selected = rounds.length ? rounds[rounds.length - 1].id : null;
    this.render();
    this.backdrop.hidden = false;
    (this.backdrop.querySelector<HTMLElement>('.zb-history-item[aria-current="true"]') ?? this.backdrop.querySelector<HTMLElement>('.zb-history-close'))?.focus();
  }

  close(restored: Round | null) {
    const doc = this.doc;
    if (!doc) return;
    this.doc = null;
    this.backdrop.hidden = true;
    this.backdrop.replaceChildren();
    this.options.onClose(doc, restored);
  }

  private render() {
    const doc = this.doc;
    if (!doc) return;
    const rounds = [...doc.history.rounds].reverse();
    const current = rounds.find((r) => r.id === this.selected) ?? null;
    const title = doc.path ? doc.path.split(/[\\/]/).pop() : t('ui.history.untitled');
    const list = rounds.length
      ? h(
          'div',
          { class: 'zb-history-list', role: 'list', 'aria-label': t('ui.history.changes_by_agents_and_on') },
          rounds.map((r) => {
            const { added, removed } = lineStats(r.before, r.after);
            return h(
              'button',
              {
                type: 'button',
                class: 'zb-history-item',
                role: 'listitem',
                'aria-current': String(r.id === this.selected),
                'data-round': String(r.id),
                on: { click: () => this.select(r.id) },
              },
              h('span', { class: 'zb-history-time' }, clockTime(r.start)),
              h('span', { class: 'zb-history-who' }, `${r.kind === 'agent' ? t('ui.history.who_agent') : t('ui.history.who_disk')}${r.edits > 1 ? tn('ui.history.changes', r.edits) : ''}`),
              h('span', { class: 'zb-history-stats' }, h('span', { class: 'is-add' }, `+${added}`), ' ', h('span', { class: 'is-del' }, `−${removed}`)),
            );
          }),
        )
      : h('p', { class: 'zb-history-empty' }, t('ui.history.no_changes_by_agents_or'));
    const diff = current ? this.diffView(current) : null;
    this.backdrop.replaceChildren(
      h(
        'div',
        { class: 'zb-history', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'zb-history-title' },
        h('h2', { class: 'zb-history-title', id: 'zb-history-title' }, t('ui.history.history_of_x', { title: title ?? '' })),
        this.note ? h('p', { class: 'zb-history-note', role: 'alert' }, this.note) : null,
        h(
          'p',
          { class: 'zb-history-help' },
          t('ui.history.each_entry_is_a_round', { undoKey: isMac() ? 'Cmd+Z' : `${t('keys.ctrl')}+Z` }),
        ),
        h('div', { class: 'zb-history-body' }, list, diff),
        h(
          'div',
          { class: 'zb-history-actions' },
          current
            ? h('button', { type: 'button', class: 'zb-history-button primary', 'data-fk': 'history:restore', on: { click: () => this.restore(current) } }, t('ui.history.restore_the_text_from_before'))
            : null,
          h('button', { type: 'button', class: 'zb-history-button zb-history-close', 'data-fk': 'history:close', on: { click: () => this.close(null) } }, t('ui.history.close')),
        ),
      ),
    );
  }

  private diffView(round: Round): HTMLElement {
    // One whole sentence for each case, so German can put the verb at the end.
    const heading =
      round.end !== round.start
        ? t('ui.history.changed_from_to', { kind: kindLabel(round.kind), start: clockTime(round.start), end: clockTime(round.end) })
        : t('ui.history.changed_at', { kind: kindLabel(round.kind), time: clockTime(round.start) });
    return diffView(round.before, round.after, heading, t('ui.history.the_changes_at_x', { time: clockTime(round.start) }));
  }

  private select(id: number) {
    this.selected = id;
    this.render();
    this.backdrop.querySelector<HTMLElement>(`.zb-history-item[data-round="${id}"]`)?.focus();
  }

  private restore(round: Round) {
    const doc = this.doc;
    if (!doc) return;
    this.close(doc.restore(round) ? round : null);
  }

  private onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close(null);
      return;
    }
    const items = [...this.backdrop.querySelectorAll<HTMLElement>('.zb-history-item')];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && i >= 0) {
      e.preventDefault();
      const next = items[Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
      this.select(Number(next.dataset.round));
      return;
    }
    if (e.key === 'Tab') {
      // Keep the focus inside the popup.
      const focusable = [...this.backdrop.querySelectorAll<HTMLElement>('button, [tabindex="0"]')].filter((el) => el.getClientRects().length > 0);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }
}

function isMac(): boolean {
  return macKeys();
}
