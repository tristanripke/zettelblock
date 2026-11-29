// One open document: an EditorView, the base text, autosave, and the merge
// of disk changes (ARCHITECTURE.md section 3).
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { ensureSyntaxTree, syntaxHighlighting, type LanguageSupport } from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { findBar } from './search';
import { ChangeSet, Compartment, EditorState, Text, Transaction, type ChangeSpec, type Extension, type StateEffect } from '@codemirror/state';
import { drawSelection, dropCursor, EditorView, keymap, rectangularSelection, showPanel, type ViewUpdate } from '@codemirror/view';
import { post } from './bridge';
import { flashEffect, flashField, scheduleClear } from './flash';
import { blockPreview } from './md/blocks';
import { docContext, markdownMode, refreshPreview, type DocContext } from './md/context';
import { csvDialect, detectDelimiter } from './md/csv';
import { proseSelection } from './md/selection';
import { csvGrid } from './md/csvgrid';
import { inlinePreview } from './md/inline';
import { markdownSupport } from './md/language';
import { linkHandlers } from './md/links';
import { previewState } from './md/state';
import { tableEditing } from './md/table';
import type { TableDialect } from './md/table-model';
import { SizeStore, tableKey } from './md/table-sizes';
import { plainSpell, spellCheck } from './spell/spell';
import { diffToChanges, type TextChange } from './merge';
import { SaveSync } from './savesync';
import { renderHtmlFacet } from './md/safehtml';
import { nextStep, outsideField, remoteEdit, ROUND_GAP_MS, RoundLog, sameText, stepSpec, type Round, type StepResult } from './outside';
import { announce } from './announce';
import { EditBar } from './editbar';
import { recoveryBar, type RecoveryAction, type RecoveryOffer } from './recovery';
import { defaultMode, fileTypeOf, isViewMode, languageFor, loadLanguage, spellKind, TABLE_LIMIT_CHARS, usesTextFont, type ViewMode } from './modes';
import { codeHighlight, markdownHighlight } from './theme';
import { findHeading } from './outline';
import { findHeadingAnchor } from './heading-anchors';
import { spellcheckExtension } from './settings';
import { captureViewState, restorePosition } from './viewstate';
import { ViewStateReporter } from './viewstate-reporter';
import { formattedPaste } from './md/paste';
import { countBar } from './countbar';
import { lineNumberGutter } from './linenumbers';
import { t, tn } from './i18n';

/** The view options of Settings, Editor (5): line numbers and the word count bar. Both are off by default. */
/**
 * What a document needs from the page around it (ARCHITECTURE.md 19.8). main.ts gives one host to every document,
 * so the editor does not import the window UI.
 */
export interface DocHost {
  /** The view options of every tab, read each time: main.ts changes them, then calls applyOptions on each document. */
  readonly options: ViewOptions;
  /** True when the Shell confirms writes (`host.writeAcks`). A document reads it once, when it opens. */
  readonly writeAcks: boolean;
  /** Extensions of the window UI for each document: the format toolbar and the editor UI (editor-ui.ts). */
  readonly extensions: Extension;
  /** The layout of the view changed (size, scrollbar, content height). */
  geometryChanged(doc: Doc): void;
  /** The edit bar asks for Undo agent change (3.5). */
  undoOutside(doc: Doc): void;
  /** The edit bar asks for the History list (3.5). */
  showHistory(doc: Doc): void;
  /** An agent changed the text. */
  agentChanged(doc: Doc): void;
  /** A button of the recovery bar (3.2). */
  recoveryAction(doc: Doc, action: RecoveryAction): void;
}

export interface ViewOptions {
  lineNumbers: boolean;
  wordCount: boolean;
  /** Render HTML in markdown (5.1), on by default. A tab can keep its own choice (Doc.setRenderHtml). */
  renderHtml: boolean;
}

/** The view mode of a document and the facts that decide its look (ARCHITECTURE.md 17). */
export interface ModeInfo {
  mode: ViewMode;
  /** The lowercase file extension without the dot, or null. */
  fileType: string | null;
  /** True when the file asked for the table mode but is too large for it (17.4). */
  tooLarge: boolean;
}

/** The fields of an `open` or `mode` message. Each can be missing (the test page). */
export interface ModeRequest {
  mode?: unknown;
  fileType?: string | null;
  tooLarge?: boolean;
}


/** The one-line notice at the top of a view (17.4). */
function noticePanel(text: string): Extension {
  return showPanel.of(() => {
    const dom = document.createElement('div');
    dom.className = 'zb-notice';
    dom.setAttribute('role', 'status');
    dom.textContent = text;
    return { dom, top: true };
  });
}

// The find chord is remappable (ARCHITECTURE.md 13), so main.ts opens the
// search panel. CodeMirror keeps its other search keys.
const searchKeys = searchKeymap.filter((b) => b.key !== 'Mod-f');

export { remoteEdit };

const AUTOSAVE_MS = 300;

export class Doc {
  /** The text of an untitled tab that the Shell has. */
  private sentUntitled: string;
  /** This tab's own Render HTML choice from the tab menu, kept in its view state. Null follows the setting. */
  private htmlOwn: boolean | null = null;
  private readonly htmlSlot = new Compartment();
  private shownHtml = true;
  /** The rounds of outside changes in this tab, for the History list (3.5). Memory only. */
  readonly history = new RoundLog();
  /** The edit bar at the top of the view (3.5). This document decides what it shows and answers its buttons. */
  private readonly bar = new EditBar({
    round: () => this.history.rounds[this.history.rounds.length - 1],
    canUseDiskVersion: () => this.unmergedDisk !== null,
    canUndo: () => {
      const next = nextStep(this.view.state, 'undo');
      return next.ok || !!next.step;
    },
    useDiskVersion: () => void this.useDiskVersion(),
    undo: () => this.app.undoOutside(this),
    showHistory: () => this.app.showHistory(this),
    close: () => this.dismissBar(),
    // The text moved without a change of the view's size, so what the page places by the view follows it here.
    slid: () => this.app.geometryChanged(this),
  });
  /** The time of the last agent write: a screen reader hears one note for each burst of writes (applyChanges). */
  private lastAgentWrite = 0;
  readonly host: HTMLElement;
  readonly view: EditorView;
  path: string | null;
  dir: string | null;
  /** The save bookkeeping: the text the disk holds, the sent texts, the disk version. */
  private readonly sync: SaveSync;
  /** The base of `sync` as a CodeMirror text, for a fast dirty check. */
  private baseDoc: Text;
  /** The disk text that a merge could not take in, for "Use the disk version". */
  private unmergedDisk: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The next try after a failed write. */
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** The view state that this document reports to the Shell (15). */
  private readonly viewReport = new ViewStateReporter({
    docId: () => this.id,
    view: () => this.view,
    tables: () => this.sizes.toJSON(this.tableKeys()),
    renderHtml: () => this.htmlOwn,
  });
  private dirty = false;
  /** The mode, spell check, and notice parts of the extensions. A mode switch reconfigures them. */
  private readonly modeSlot = new Compartment();
  private readonly spellSlot = new Compartment();
  private readonly noticeSlot = new Compartment();
  /** The recovery bar, while the Shell keeps edits for this tab (3.2). */
  private readonly recoverySlot = new Compartment();
  private offer: RecoveryOffer | null = null;
  /** Line numbers and the word count bar (5). A mode switch or a settings change reconfigures them. */
  private readonly gutterSlot = new Compartment();
  private readonly countSlot = new Compartment();
  private shownOptions: ViewOptions;
  private modeInfo: ModeInfo;
  /** The CSV dialect. The delimiter stays the same while the tab is open (17.4). */
  private dialect: TableDialect | null = null;
  private dialectType: string | null = null;
  /** The loaded language for syntax colors in plain mode. */
  private language: LanguageSupport | null = null;
  /** Column widths and row heights of the tables (ARCHITECTURE.md 12.1, 15). */
  private readonly sizes = new SizeStore();

  constructor(
    readonly id: string,
    text: string,
    path: string | null,
    dir: string | null,
    parent: HTMLElement,
    private readonly app: DocHost,
    viewState?: unknown,
    mode?: ModeRequest,
    version?: number,
  ) {
    this.shownOptions = { ...app.options };
    this.path = path;
    this.dir = dir;
    this.sync = new SaveSync(id, text, app.writeAcks, typeof version === 'number' ? version : 0);
    this.baseDoc = Text.of(text.split('\n'));
    this.sentUntitled = text;
    // A restored untitled tab with text still has something to save.
    this.dirty = !path && text !== '';
    this.host = document.createElement('div');
    this.host.className = 'zb-view';
    this.host.dataset.docId = id;
    this.host.setAttribute('inert', '');
    parent.appendChild(this.host);
    this.modeInfo = this.resolveMode(mode ?? {}, text);
    this.language = languageFor(this.modeInfo.fileType)?.support ?? null;
    if (this.modeInfo.mode === 'table') this.csv(text);
    this.applyHostClasses();

    // The table sizes come with the stored view state. Read them before the view builds its tables.
    this.sizes.load((viewState as { tables?: unknown } | undefined)?.tables);
    const own = (viewState as { renderHtml?: unknown } | undefined)?.renderHtml;
    this.htmlOwn = typeof own === 'boolean' ? own : null;
    this.shownHtml = this.renderHtml;
    const ctx: DocContext = {
      docId: id,
      sizes: this.sizes,
      sizesChanged: () => this.viewReport.schedule(true),
      tableHeights: new Map(),
      dir: () => this.dir,
      openLink: (kind, target) => post({ type: 'openLink', docId: id, kind, target }),
      scrollToHeading: (heading) => {
        const line = findHeading(this.view.state, heading);
        if (line) this.scrollToLine(line);
      },
      scrollToAnchor: (anchor) => {
        const line = findHeadingAnchor(this.view.state, anchor);
        if (line !== null) this.scrollToLine(line);
      },
    };

    this.view = new EditorView({
      parent: this.host,
      state: EditorState.create({
        doc: text,
        extensions: [
          docContext.of(ctx),
          history(),
          drawSelection(),
          // The selection highlight hugs the text of each line (md/selection.ts). drawSelection() keeps the cursor.
          proseSelection,
          // The name of the text box for a screen reader and dictation tools: the file name. CodeMirror gives role=textbox and aria-multiline itself.
          EditorView.contentAttributes.of(() => ({ 'aria-label': this.fileName() })),
          dropCursor(),
          rectangularSelection(),
          EditorState.allowMultipleSelections.of(true),
          EditorView.lineWrapping,
          // The top panels stack in this order: the notice of a large file, the recovery bar of 3.2, the edit bar
          // of 3.5, and the Find bar, which sits right above the text it searches (19.6).
          this.noticeSlot.of(this.noticeExtensions()),
          this.recoverySlot.of([]),
          this.bar.extension,
          findBar(),
          highlightSelectionMatches(),
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeys, indentWithTab]),
          previewState,
          this.modeSlot.of(this.modeExtensions()),
          flashField,
          spellcheckExtension(),
          this.spellSlot.of(this.spellExtensions()),
          this.gutterSlot.of(this.gutterExtensions()),
          this.countSlot.of(this.countExtensions()),
          this.htmlSlot.of(renderHtmlFacet.of(this.shownHtml)),
          outsideField,
          this.app.extensions,
          formattedPaste,
          EditorView.updateListener.of((u) => this.onUpdate(u)),
        ],
      }),
    });
    void this.loadLanguage();
    this.view.scrollDOM.addEventListener('scroll', () => this.viewReport.schedule(), { passive: true });
    // Restore the position from the last run. CodeMirror scrolls in its first
    // measure, also when the view is hidden (it keeps its layout).
    restorePosition(this.view, viewState, 'restore the view state');
  }

  /* View modes (ARCHITECTURE.md 17) */

  get mode(): ModeInfo {
    return { ...this.modeInfo };
  }

  /** Fill in the missing fields of a mode request, and apply the table size limit. */
  private resolveMode(request: ModeRequest, text: string): ModeInfo {
    const fileType = request.fileType !== undefined ? request.fileType : fileTypeOf(this.path);
    let mode = isViewMode(request.mode) ? request.mode : defaultMode(fileType);
    let tooLarge = request.tooLarge === true;
    if (mode === 'table' && text.length > TABLE_LIMIT_CHARS) {
      mode = 'plain';
      tooLarge = true;
    }
    return { mode, fileType, tooLarge };
  }

  /** The CSV dialect. `text` is for the constructor, before the view exists. */
  private csv(text?: string): TableDialect {
    if (!this.dialect || this.dialectType !== this.modeInfo.fileType) {
      this.dialect = csvDialect(detectDelimiter(text ?? this.text, this.modeInfo.fileType));
      this.dialectType = this.modeInfo.fileType;
    }
    return this.dialect;
  }

  private modeExtensions(): Extension {
    switch (this.modeInfo.mode) {
      case 'markdown':
        return [markdownMode.of(true), markdownSupport(), syntaxHighlighting(markdownHighlight), tableEditing, blockPreview, inlinePreview, linkHandlers];
      case 'plain':
        return [syntaxHighlighting(codeHighlight), this.language ?? []];
      case 'table':
        return [tableEditing, csvGrid(this.csv())];
    }
  }

  private spellExtensions(): Extension {
    const kind = spellKind(this.modeInfo.mode, this.modeInfo.fileType);
    if (kind === 'off') return [];
    return kind === 'words' ? [plainSpell.of(true), spellCheck()] : spellCheck();
  }

  private noticeExtensions(): Extension {
    return this.modeInfo.tooLarge && this.modeInfo.mode === 'plain' ? noticePanel(t('editor.doc.this_file_is_too_large')) : [];
  }

  /** Line numbers in the markdown and plain text views. The table view keeps its own row numbers. */
  private gutterExtensions(): Extension {
    return this.shownOptions.lineNumbers && this.modeInfo.mode !== 'table' ? lineNumberGutter() : [];
  }

  private countExtensions(): Extension {
    if (!this.shownOptions.wordCount) return [];
    const mode = this.modeInfo.mode;
    if (mode !== 'table') return countBar({ kind: mode });
    const dialect = this.csv();
    return countBar({ kind: 'table', rows: (text) => (dialect.parse(text)?.rows ?? []).map((r) => r.cells.map((c) => dialect.unescape(c.raw))) });
  }

  /** Show the view options of the host. Nothing moves: the gutter sits in the margin (styles.css). */
  applyOptions() {
    const next = { ...this.app.options };
    const effects: StateEffect<unknown>[] = [];
    if (next.lineNumbers !== this.shownOptions.lineNumbers) {
      this.shownOptions.lineNumbers = next.lineNumbers;
      effects.push(this.gutterSlot.reconfigure(this.gutterExtensions()));
    }
    if (next.wordCount !== this.shownOptions.wordCount) {
      this.shownOptions.wordCount = next.wordCount;
      effects.push(this.countSlot.reconfigure(this.countExtensions()));
    }
    effects.push(...this.htmlEffects());
    if (effects.length) this.view.dispatch({ effects });
  }

  /** Render HTML in this tab: its own choice from the tab menu, else the setting (5.1). */
  get renderHtml(): boolean {
    return this.htmlOwn ?? this.app.options.renderHtml;
  }

  /** True when the tab keeps its own Render HTML choice. */
  get hasOwnRenderHtml(): boolean {
    return this.htmlOwn !== null;
  }

  /** The tab menu's switch: from now on the tab keeps this choice, also over a restart (its view state). */
  setRenderHtml(on: boolean) {
    this.htmlOwn = on;
    const effects = this.htmlEffects();
    if (effects.length) this.view.dispatch({ effects });
    this.viewReport.schedule();
  }

  private htmlEffects(): StateEffect<unknown>[] {
    const on = this.renderHtml;
    if (on === this.shownHtml) return [];
    this.shownHtml = on;
    return [this.htmlSlot.reconfigure(renderHtmlFacet.of(on)), refreshPreview.of(null)];
  }

  private applyHostClasses() {
    const { mode, fileType } = this.modeInfo;
    this.host.dataset.mode = mode;
    this.host.classList.toggle('font-code', mode === 'plain' && !usesTextFont(fileType));
  }

  /** Load the language for syntax colors in plain mode, then show it. */
  private async loadLanguage() {
    const fileType = this.modeInfo.fileType;
    if (this.language || this.modeInfo.mode !== 'plain' || !languageFor(fileType)) return;
    const support = await loadLanguage(fileType);
    if (!support || this.modeInfo.fileType !== fileType) return;
    this.language = support;
    if (this.modeInfo.mode === 'plain') this.view.dispatch({ effects: this.modeSlot.reconfigure(this.modeExtensions()) });
  }

  /**
   * Switch the view mode (17.3). The undo history stays. The selection and the
   * first visible line stay, so the text under the cursor stays in view.
   */
  setMode(request: ModeRequest) {
    const next = this.resolveMode(request, this.text);
    const prev = this.modeInfo;
    if (next.mode === prev.mode && next.fileType === prev.fileType && next.tooLarge === prev.tooLarge) return;
    const position = captureViewState(this.view);
    if (next.fileType !== prev.fileType) this.language = languageFor(next.fileType)?.support ?? null;
    this.modeInfo = next;
    this.applyHostClasses();
    this.view.dispatch({
      effects: [
        this.modeSlot.reconfigure(this.modeExtensions()),
        this.spellSlot.reconfigure(this.spellExtensions()),
        this.noticeSlot.reconfigure(this.noticeExtensions()),
        this.gutterSlot.reconfigure(this.gutterExtensions()),
        this.countSlot.reconfigure(this.countExtensions()),
      ],
    });
    restorePosition(this.view, position, 'keep the position after a mode switch');
    void this.loadLanguage();
  }

  /**
   * The keys of the tables in the document now (15). Sizes with other keys
   * are gone. Undefined means "keep all": in plain mode no table shows, and a
   * long document may not be parsed to its end yet.
   */
  private tableKeys(): Set<string> | undefined {
    const state = this.view.state;
    if (this.modeInfo.mode === 'table') return new Set([tableKey(0, state.doc.line(1).text)]);
    if (this.modeInfo.mode !== 'markdown') return undefined;
    const tree = ensureSyntaxTree(state, state.doc.length, 50);
    if (!tree) return undefined;
    const keys = new Set<string>();
    let index = 0;
    tree.iterate({
      enter(node) {
        if (node.name !== 'Table') return;
        keys.add(tableKey(index++, state.doc.lineAt(node.from).text));
        return false;
      },
    });
    return keys;
  }

  /** True when the last line of the document is in view (17.5). */
  private showsEnd(): boolean {
    // The height map knows where the last line is, also when it is not drawn yet.
    const view = this.view;
    const last = view.lineBlockAt(view.state.doc.length);
    const box = view.scrollDOM.getBoundingClientRect();
    return box.height > 0 && view.documentTop + last.bottom <= box.top + view.scrollDOM.clientHeight + 2;
  }

  /** The file name of the tab, or "Untitled": the name of its text box for a screen reader. */
  fileName(): string {
    return this.path ? (this.path.split(/[\\/]/).pop() ?? this.path) : t('ui.state.untitled');
  }

  get text(): string {
    return this.view.state.doc.toString();
  }

  get isDirty(): boolean {
    return this.dirty;
  }

  private onUpdate(update: ViewUpdate) {
    if (update.geometryChanged) this.app.geometryChanged(this);
    if (update.selectionSet) this.viewReport.schedule();
    if (!update.docChanged) return;
    const userEdit = update.transactions.some((tr) => tr.docChanged && !tr.annotation(remoteEdit));
    if (userEdit) {
      this.scheduleAutosave();
      // The next outside change starts a new round in the History list (3.5).
      this.history.closeRound();
    }
    this.updateDirty();
  }

  /* Undo agent change and the History list (ARCHITECTURE.md 3.5). */

  /** The edits that the Shell kept for this tab, while it offers them (3.2). */
  get recovery(): RecoveryOffer | null {
    return this.offer;
  }

  /** Show the recovery bar for edits that the Shell kept. It stays until the Shell sends recoveryDone. */
  offerRecovery(offer: RecoveryOffer) {
    this.offer = offer;
    this.view.dispatch({ effects: this.recoverySlot.reconfigure(recoveryBar(offer, (action) => this.app.recoveryAction(this, action))) });
  }

  /** The user chose, and the Shell no longer keeps the edits: the recovery bar goes. */
  endRecovery() {
    if (!this.offer) return;
    this.offer = null;
    this.view.dispatch({ effects: this.recoverySlot.reconfigure([]) });
  }

  /** Hide the bar until the next outside change. */
  dismissBar() {
    this.bar.dismiss();
    this.view.focus();
  }

  /** A short note in the bar, for example after an undo. */
  showBarNote(note: string) {
    announce(note);
    this.bar.showNote(note);
  }

  /** The next step of "Undo agent change" or "Redo agent change", or why there is none. */
  outsideStep(which: 'undo' | 'redo'): StepResult {
    return nextStep(this.view.state, which);
  }

  /** Apply the next undo or redo step and return the result. On success the text flashes and scrolls into view. */
  runOutsideStep(which: 'undo' | 'redo'): StepResult {
    const next = nextStep(this.view.state, which);
    if (!next.ok) return next;
    const spec = stepSpec(next.step, which);
    const newDoc = spec.changes.apply(this.view.state.doc);
    const flash = flashEffect(spec.changes, newDoc);
    let first = -1;
    spec.changes.iterChangedRanges((_fa, _ta, fromB) => {
      if (first < 0) first = fromB;
    });
    this.view.dispatch({
      ...spec,
      effects: [flash.effect, ...(first >= 0 ? [EditorView.scrollIntoView(first, { y: 'center' })] : [])],
    });
    scheduleClear(this.view, flash.id);
    return next;
  }

  /**
   * Restore the text from before a round (3.5). It goes into the user's undo history,
   * so Ctrl+Z takes the restore back. Returns false when the text is already that.
   */
  restore(round: Round): boolean {
    if (sameText(this.view.state.doc, round.before)) return false;
    const changes = ChangeSet.of(diffToChanges(this.text, round.before) as ChangeSpec[], this.view.state.doc.length);
    const flash = flashEffect(changes, changes.apply(this.view.state.doc));
    this.view.dispatch({ changes, effects: flash.effect, userEvent: 'input.restore', scrollIntoView: true });
    scheduleClear(this.view, flash.id);
    return true;
  }

  private updateDirty() {
    // An untitled tab has something to save while it has text. Show the dot only when there
    // is something to save that has not been saved. Its text goes first, so the Shell's copy agrees with the dot.
    const dirty = this.path ? !this.view.state.doc.eq(this.baseDoc) : this.view.state.doc.length > 0;
    if (dirty !== this.dirty) {
      if (!this.path) this.save(false);
      this.dirty = dirty;
      post({ type: 'dirty', docId: this.id, dirty });
    }
  }

  /** Take the base of `sync` after it moved. */
  private syncBase() {
    const base = this.sync.baseText;
    if (!sameText(this.baseDoc, base)) this.baseDoc = Text.of(base.split('\n'));
  }

  scheduleAutosave() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    // An untitled document goes to the state of the Shell, not to a file (ARCHITECTURE.md 14.1).
    this.timer = setTimeout(() => this.save(false), AUTOSAVE_MS);
  }

  /** Send `changed` when the text differs from the base, or always when `force` is set. */
  save(force: boolean) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const text = this.text;
    // Untitled: the Shell keeps the text and the tab stays unsaved, so the base and the
    // dirty state do not change. Empty text goes too: the Shell then deletes its copy.
    if (!this.path) {
      if (force || text !== this.sentUntitled) post({ type: 'changed', docId: this.id, text });
      this.sentUntitled = text;
      return;
    }
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const message = this.sync.save(text, force);
    if (message) post(message);
    this.syncBase();
    this.updateDirty();
  }

  /** Send a pending autosave or a failed write at once (`flush` op). */
  flush() {
    if (this.timer || this.retryTimer || (this.path && this.dirty)) this.save(false);
  }

  /** The Shell wrote the text of `seq` to the disk: the tab is clean when the text is still that. */
  written(seq: number) {
    if (!this.sync.written(seq)) return;
    this.syncBase();
    this.updateDirty();
  }

  /** The write of `seq` failed. The tab stays dirty, and the page tries again later. */
  writeFailed(seq: number) {
    const wait = this.sync.writeFailed(seq);
    if (wait === null) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.save(false);
    }, wait);
    this.updateDirty();
  }

  /** The Shell finished Save As, or the file moved. */
  saved(path: string, dir: string | null) {
    this.path = path;
    this.dir = dir;
    this.view.dispatch({ effects: refreshPreview.of(null) });
    // The user can type between the `read` and this message. Send the text now.
    this.save(false);
  }

  /**
   * Merge a disk change (ARCHITECTURE.md 3.3). `version` and `ackSeq` come from a Shell with write acks: the merge
   * base is then the last text the disk was known to hold, not the text the page sent last.
   */
  external(disk: string, version?: number, ackSeq?: number | null): { conflicts: number } {
    const { target, conflicts, needsSave } = this.sync.external(this.text, disk, version, ackSeq);
    this.syncBase();
    this.applyText(target, 'external');
    if (needsSave) this.scheduleAutosave();
    this.updateDirty();
    // A hunk that both changed keeps the local text. Say so, and keep the disk text.
    this.unmergedDisk = conflicts > 0 ? disk : null;
    if (conflicts > 0) this.showBarNote(tn('editor.doc.x_changes_from_disk_could_not', conflicts, { count: conflicts }));
    return { conflicts };
  }

  /** Take the disk text that a merge could not take in, as a user edit (Ctrl+Z takes it back). */
  useDiskVersion(): boolean {
    const disk = this.unmergedDisk;
    this.unmergedDisk = null;
    if (disk === null || sameText(this.view.state.doc, disk)) return false;
    const changes = ChangeSet.of(diffToChanges(this.text, disk) as ChangeSpec[], this.view.state.doc.length);
    const flash = flashEffect(changes, changes.apply(this.view.state.doc));
    this.view.dispatch({ changes, effects: flash.effect, userEvent: 'input.restore', scrollIntoView: true });
    scheduleClear(this.view, flash.id);
    this.dismissBar();
    return true;
  }

  /** Replace the whole text through a minimal diff. */
  applyText(target: string, kind: 'external' | 'agent') {
    this.applyChanges(diffToChanges(this.text, target), kind);
  }

  /**
   * Dispatch changes from outside (disk or agent). The changes do not go into
   * the undo history, so Ctrl+Z undoes only the user's own edits. The scroll
   * position stays on the same content, and the new text flashes.
   */
  applyChanges(changes: readonly TextChange[], kind: 'external' | 'agent') {
    if (changes.length === 0) return;
    const view = this.view;
    // A growing file (a log) stays in view at its end when the user is at the end (17.5).
    const follow = kind === 'external' && this.modeInfo.mode === 'plain' && this.showsEnd();
    const set = ChangeSet.of(changes as ChangeSpec[], view.state.doc.length);
    const newDoc = set.apply(view.state.doc);
    const snapshot = view.scrollSnapshot().map(set);
    const flash = flashEffect(set, newDoc);
    const before = this.text;
    view.dispatch({
      changes: set,
      effects: snapshot ? [snapshot, flash.effect] : [flash.effect],
      annotations: [remoteEdit.of(kind), Transaction.addToHistory.of(false), Transaction.userEvent.of(kind === 'agent' ? 'input.agent' : 'input.external')],
    });
    scheduleClear(view, flash.id);
    // The History list and the edit bar (3.5).
    if (this.history.record(kind, before, this.text, Date.now())) this.bar.changed();
    this.bar.render();
    if (follow) view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.length, { y: 'end', yMargin: 24 }) });
    if (kind === 'agent') {
      // Read out once for each burst of agent writes, not for each write. Saves and disk changes are not read out.
      const now = Date.now();
      if (now - this.lastAgentWrite > ROUND_GAP_MS) announce(t('editor.doc.announce_agent_change', { file: this.fileName() }));
      this.lastAgentWrite = now;
      this.scheduleAutosave();
      this.app.agentChanged(this);
    }
  }

  scrollToLine(line: number) {
    const pos = this.view.state.doc.line(line).from;
    this.view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 24 }) });
  }

  show() {
    this.host.classList.add('is-active');
    this.host.removeAttribute('inert');
    this.view.requestMeasure();
  }

  hide() {
    this.host.classList.remove('is-active');
    this.host.setAttribute('inert', '');
  }

  destroy() {
    if (this.timer) clearTimeout(this.timer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.viewReport.stop();
    this.timer = null;
    this.view.destroy();
    this.host.remove();
  }
}
