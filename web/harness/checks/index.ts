// The check groups of the test page, in one record. The page lists them for the runner (harness/run.mjs).
import { agentsCopyCheck } from './agents-copy';
import { recordingRowCheck } from './recording-row';
import { shortcutsCheck } from './shortcuts';
import { settingsSearchCheck } from './settings-search';
import { dialogSizeCheck } from './dialog-size';
import { permissionsCheck } from './permissions';
import { tableHoldCheck } from './table-hold';
import { selectionHugCheck } from './selection-hug';
import { tablePasteCheck } from './table-paste';
import { tableWaysOutCheck } from './table-ways-out';
import { csvBreakCheck } from './csv-break';
import { tableTextMenuCheck } from './table-text-menu';
import { tableBesideCheck } from './table-beside';
import { tableScrollRuleCheck } from './table-scroll-rule';
import { tableSizeUndoCheck } from './table-size-undo';
import { tableFixedWidthCheck } from './table-fixed-width';
import { tableLongWordCheck } from './table-long-word';
import { bigTableCheck } from './big-table';
import { tableHtmlCheck } from './table-html';
import { tableHoverCheck } from './table-hover';
import { tableCellCheck } from './table-cell';
import { reducedMotionCheck } from './reduced-motion';
import { clockLocaleCheck } from './clock-locale';
import { tableDragBarCheck } from './table-drag-bar';
import { formatCheck } from './format';
import { listIndentCheck } from './list-indent';
import { htmlFormatCheck } from './html-format';
import { brCheck } from './br';
import { undoScrollCheck } from './undo-scroll';
import { keynavCheck } from './keynav';
import { announceCheck } from './announce';
import { editBarSlideCheck } from './edit-bar-slide';
import { selectionOnBackgroundCheck } from './selection-on-background';
import { editBarAboveFindCheck } from './edit-bar-above-find';
import { findCheck } from './find';
import { findNarrowCheck } from './find-narrow';
import { safeHtmlCheck } from './safe-html';
import { saveSyncCheck } from './save-sync';
import { pasteCheck } from './paste';
import { agentUndoCheck } from './agent-undo';
import { flashCheck } from './flash';
import { updateCheck } from './update';
import { menusAndDialogsCheck } from './menus-and-dialogs';
import { widthDragCheck } from './width-drag';
import { tabHoverCheck } from './tab-hover';
import { panelLineCheck } from './panel-line';
import { historyLayoutCheck } from './history-layout';
import { settingsLayoutCheck } from './settings-layout';
import { zoomCheck } from './zoom';
import { focusCheck } from './focus';
import { toolbarCheck } from './toolbar';
import { contextMenuCheck } from './context-menu';
import { viewOptionsCheck } from './view-options';
import { widthSmoothCheck } from './width-smooth';
import { dragEndCheck } from './drag-end';
import { noticesSizeCheck } from './notices-size';
import { chromeCheck } from './chrome';
import { closeCheckCheck } from './close-check';
import { recoveryBarCheck } from './recovery-bar';
import { viewPlaceCheck } from './view-place';
import { editBarStructureCheck } from './edit-bar-structure';
import { themeBackgroundsCheck } from './theme-backgrounds';
import { firstThemeCheck } from './first-theme';
import { panesCheck } from './panes';
import { whatsNewCheck } from './whats-new';
import { germanCheck } from './german';
import { rightClickCheck } from './right-click';
import { transportTest } from './transport';

/** Every check group of the page, in the order the runner (harness/run.mjs) runs them. Each returns its PASS and FAIL lines. */
export const CHECKS: Record<string, () => Promise<string[]>> = {
  transportTest,
  recordingRowCheck,
  shortcutsCheck,
  settingsSearchCheck,
  germanCheck,
  rightClickCheck,
  contextMenuCheck,
  pasteCheck,
  viewOptionsCheck,
  whatsNewCheck,
  panesCheck,
  safeHtmlCheck,
  saveSyncCheck,
  noticesSizeCheck,
  brCheck,
  undoScrollCheck,
  tableHoldCheck,
  tableLongWordCheck,
  tableSizeUndoCheck,
  tableFixedWidthCheck,
  selectionHugCheck,
  selectionOnBackgroundCheck,
  tablePasteCheck,
  tableWaysOutCheck,
  csvBreakCheck,
  tableTextMenuCheck,
  tableBesideCheck,
  tableScrollRuleCheck,
  keynavCheck,
  editBarSlideCheck,
  editBarAboveFindCheck,
  reducedMotionCheck,
  clockLocaleCheck,
  announceCheck,
  bigTableCheck,
  htmlFormatCheck,
  tableHtmlCheck,
  tableHoverCheck,
  tableCellCheck,
  tableDragBarCheck,
  dialogSizeCheck,
  historyLayoutCheck,
  agentsCopyCheck,
  toolbarCheck,
  chromeCheck,
  updateCheck,
  menusAndDialogsCheck,
  findCheck,
  findNarrowCheck,
  focusCheck,
  permissionsCheck,
  flashCheck,
  settingsLayoutCheck,
  zoomCheck,
  agentUndoCheck,
  panelLineCheck,
  tabHoverCheck,
  widthDragCheck,
  widthSmoothCheck,
  dragEndCheck,
  listIndentCheck,
  formatCheck,
  closeCheckCheck,
  recoveryBarCheck,
  viewPlaceCheck,
  editBarStructureCheck,
  themeBackgroundsCheck,
  firstThemeCheck,
};

/**
 * The groups written for every Shell that the page plays. The others need the window UI of the Tauri preset (the
 * tab strip, the editor menu, the Shell that keeps the privacy note), so the page lists them only there.
 */
export const EVERY_SHELL = new Set([
  'transportTest',
  'rightClickCheck',
  'contextMenuCheck',
  'panesCheck',
  'dialogSizeCheck',
  'chromeCheck',
  'updateCheck',
  'menusAndDialogsCheck',
  'findCheck',
  'focusCheck',
  'permissionsCheck',
  'flashCheck',
  'settingsLayoutCheck',
  'widthDragCheck',
  'widthSmoothCheck',
  'dragEndCheck',
  'listIndentCheck',
  'viewPlaceCheck',
  'editBarStructureCheck',
  'themeBackgroundsCheck',
  'firstThemeCheck',
]);
