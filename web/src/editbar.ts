// The edit bar at the top of a document (ARCHITECTURE.md 3.5): who changed the file from outside and when, a note
// after an undo or a merge, and the Undo agent change, History and close buttons. The document decides what applies
// and answers the buttons through EditBarHost, and the bar draws it and slides in and out.
import type { Extension } from '@codemirror/state';
import { showPanel, type EditorView } from '@codemirror/view';
import { formatLocale, hourCycle, t } from './i18n';
import { afterTableDrag, tableDragRunning } from './md/table-drag';
import { lineStats, type OutsideKind, type Round } from './outside';

/** The time of day for the edit bar and the History list: 11:42 or 11:42 AM, in the locale and clock of times. */
export function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(formatLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: hourCycle() });
}

/** "Agent" or "Disk" in the edit bar and the History list (3.5). */
export function kindLabel(kind: OutsideKind): string {
  return kind === 'agent' ? t('editor.doc.an_agent') : t('editor.doc.a_program_on_disk');
}

/** How long the edit bar slides in or out (3.5), and its easing: a soft start and a calm end, with no jump. */
const BAR_SLIDE_MS = 180;
const BAR_SLIDE_EASING = 'cubic-bezier(0.4, 0, 0.2, 1)';

/** What the bar reads of its document, and what its buttons ask of it. */
export interface EditBarHost {
  /** The newest round of outside changes, if there is one. */
  round(): Round | undefined;
  /** True when a merge left disk changes out, so a note can offer the disk version. */
  canUseDiskVersion(): boolean;
  /** True when Undo agent change has a step to take. */
  canUndo(): boolean;
  useDiskVersion(): void;
  undo(): void;
  showHistory(): void;
  /** The user closed the bar. */
  close(): void;
  /** Put the keyboard focus in the text, at its caret. */
  focusText(): void;
  /** A slide of the bar ended, and the text sits in its new place. */
  slid(): void;
}

export class EditBar {
  private dom: HTMLElement | null = null;
  private view: EditorView | null = null;
  private dismissed = true;
  private note: string | null = null;
  /** The animations of the slide that runs now (slide), the bar's first. */
  private animations: Animation[] = [];
  private sliding: 'in' | 'out' | null = null;
  /** The slide that waits for a drag in a table to end, if one does. */
  private held: boolean | null = null;
  /** The bar as a top panel of the view. */
  readonly extension: Extension = showPanel.of((view) => {
    this.view = view;
    return { dom: this.make(), top: true };
  });

  constructor(private readonly host: EditBarHost) {}

  /** A new round of outside changes: the bar shows it, with no note. */
  changed() {
    this.dismissed = false;
    this.note = null;
  }

  /** Hide the bar until the next outside change. */
  dismiss() {
    this.dismissed = true;
    this.note = null;
    this.render();
  }

  /** Show a short note in the bar, for example after an undo. */
  showNote(note: string) {
    this.note = note;
    this.dismissed = false;
    this.render();
  }

  private make(): HTMLElement {
    const dom = document.createElement('div');
    dom.className = 'zb-agentbar';
    // Not a live region: the bar is drawn again at each write. A screen reader hears announce() instead.
    dom.hidden = true;
    this.dom = dom;
    return dom;
  }

  /** Draw the bar for the newest round or the note, or slide it out when there is neither. */
  render() {
    const dom = this.dom;
    if (!dom) return;
    const round = this.host.round();
    if (this.dismissed || (!round && !this.note)) {
      this.slide(false);
      return;
    }
    // The focused button goes with the old buttons below, so the new bar gives the focus back.
    const focused = document.activeElement instanceof HTMLElement && dom.contains(document.activeElement) ? document.activeElement.dataset.fk : undefined;
    /** `toText`: after a pointer click the user writes on, so the focus goes to the text. A key's click has detail 0. */
    const button = (label: string, fk: string, click: () => void, toText = false) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'zb-agentbar-button';
      b.dataset.fk = fk;
      b.textContent = label;
      // A narrow bar cuts the label short with an ellipsis: the hover shows it whole.
      b.title = label;
      b.addEventListener('click', (e) => {
        click();
        if (toText && e.detail > 0) this.host.focusText();
      });
      return b;
    };
    const text = document.createElement('span');
    text.className = 'zb-agentbar-text';
    if (this.note) text.textContent = this.note;
    else if (round) {
      const { added, removed } = lineStats(round.before, round.after);
      text.textContent = t('editor.doc.x_changed_this_file_at', { kind: kindLabel(round.kind), time: clockTime(round.end), added, removed });
    }
    text.title = text.textContent ?? '';
    const close = button('×', 'agentbar:close', () => this.host.close());
    close.classList.add('zb-agentbar-close');
    close.setAttribute('aria-label', t('editor.doc.close_the_bar'));
    close.title = t('editor.doc.close_the_bar');
    const parts: Node[] = [text];
    if (this.note && this.host.canUseDiskVersion()) parts.push(button(t('editor.doc.use_the_disk_version'), 'agentbar:disk', () => this.host.useDiskVersion()));
    if (this.host.canUndo()) parts.push(button(t('editor.doc.undo_agent_change'), 'agentbar:undo', () => this.host.undo(), true));
    parts.push(button(t('editor.doc.history'), 'agentbar:history', () => this.host.showHistory()), close);
    dom.replaceChildren(...parts);
    if (focused) {
      const same = dom.querySelector<HTMLElement>(`[data-fk="${focused}"]`);
      if (same) same.focus({ preventScroll: true });
      else this.host.focusText();
    }
    this.slide(true);
  }

  /**
   * Show or hide the edit bar. It takes its row in the layout and pushes the text down, as a top panel does, but it
   * slides in from above in BAR_SLIDE_MS (and back out), so the text eases instead of jumping (3.5). A transform moves
   * the bar, the panels below it and the scroller, so the page lays out at the start and the end of a slide, not in
   * each of its frames. For the whole slide the bar keeps its row, and the scroller reaches below its place by the bar's
   * height, clipped by the editor, so no gap shows under the text. The bar is clipped at the top of its row, so it never
   * draws over a panel above it, and the panels' strip is clipped at its moving bottom, so the text shows there.
   * The animations are made in the same task as the change, so no frame shows the bar at its full height first. They
   * hold their first frame until the frame with the change has drawn, and a change during a slide carries on from where
   * the text is now. A hidden window draws no frames, so there the bar slides in when the window shows again. While a
   * drag in a table runs, the slide waits for its end. With reduced motion the bar shows and goes at once.
   */
  private slide(show: boolean) {
    const dom = this.dom;
    const view = this.view;
    if (!dom || !view) return;
    const shown = !dom.hidden && this.sliding !== 'out';
    if (show === shown && this.sliding === null) return;
    if ((show && this.sliding === 'in') || (!show && this.sliding === 'out')) return;
    const scroller = view.scrollDOM;
    const finish = () => {
      for (const a of this.animations) a.cancel();
      this.animations = [];
      this.sliding = null;
      view.dom.style.removeProperty('overflow');
      scroller.style.removeProperty('margin-bottom');
      if (!show) {
        dom.hidden = true;
        dom.replaceChildren();
      }
      this.host.slid();
    };
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || typeof dom.animate !== 'function') {
      dom.hidden = false;
      return finish();
    }
    if (tableDragRunning()) {
      if (this.held === null)
        afterTableDrag(() => {
          const held = this.held;
          this.held = null;
          if (held !== null) this.slide(held);
        });
      this.held = show;
      return;
    }
    // How far the text sits above its place under the whole bar: the bar's height while the bar is hidden, else where
    // the running slide has it now.
    const wasHidden = dom.hidden;
    dom.hidden = false;
    const height = dom.offsetHeight;
    let from = wasHidden ? height : 0;
    if (this.animations.length) from = Math.min(height, Math.max(0, -new DOMMatrixReadOnly(getComputedStyle(scroller).transform).m42));
    for (const a of this.animations) a.cancel();
    const to = show ? 0 : height;
    // The layout of the whole slide, the same in both directions, so a slide that turns lays out nothing.
    view.dom.style.overflow = 'clip';
    scroller.style.marginBottom = `${-height}px`;
    const strip = dom.parentElement;
    const below = strip ? [...strip.children].slice([...strip.children].indexOf(dom) + 1).filter((el): el is HTMLElement => el instanceof HTMLElement && !el.hidden) : [];
    const timing: KeyframeAnimationOptions = { duration: BAR_SLIDE_MS, easing: BAR_SLIDE_EASING, fill: 'forwards' };
    const moved = (up: number): Keyframe => ({ transform: `translateY(${-up}px)` });
    const animations = [
      dom.animate([{ ...moved(from), clipPath: `inset(${from}px 0 0 0)` }, { ...moved(to), clipPath: `inset(${to}px 0 0 0)` }], timing),
      ...below.map((el) => el.animate([moved(from), moved(to)], timing)),
      ...(strip ? [strip.animate([{ clipPath: `inset(0 0 ${from}px 0)` }, { clipPath: `inset(0 0 ${to}px 0)` }], timing)] : []),
      scroller.animate([moved(from), moved(to)], timing),
    ];
    this.animations = animations;
    this.sliding = show ? 'in' : 'out';
    animations[0].onfinish = () => {
      if (this.animations === animations) finish();
    };
    // The work of the change lands in the next frame: the new text drawn, and in a large table the layout of its grid
    // and the cell that opens at the caret. That cell's editor measures and draws its caret in a frame callback of the
    // frame after, which runs after this one's second callback. The slide holds its first frame until those frame
    // callbacks have run: the timer runs after them. So its time runs only in the frames after that work, and every
    // step is small. A slide that something else has paused or moved on stays as it is.
    for (const a of animations) a.pause();
    const play = () => {
      if (this.animations === animations && animations.every((a) => a.playState === 'paused' && a.currentTime === 0)) for (const a of animations) a.play();
    };
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(play, 0)));
  }
}
