// Small line icons (24 x 24, stroke). The shapes follow the Lucide icon set
// (ISC license).

import { t } from '../i18n';

const paths: Record<string, string> = {
  pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  clipboard:
    '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4M12 16h4M8 11h.01M8 16h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  checkCircle: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  flame:
    '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01"/>',
  alert: '<path d="m21.7 18-8-14a2 2 0 0 0-3.5 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3Z"/><path d="M12 9v4M12 17h.01"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
  bug: '<rect x="8" y="6" width="8" height="14" rx="4"/><path d="M19 7l-3 2M5 7l3 2M19 19l-3-2M5 19l3-2M20 13h-4M4 13h4M10 4l1 2M14 4l-1 2"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  quote:
    '<path d="M3 21c3 0 7-1 7-8V5c0-1.2-.8-2-2-2H4c-1.2 0-2 .8-2 2v6c0 1.2.8 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 0-1 1v3c0 1 0 1 1 1z"/><path d="M15 21c3 0 7-1 7-8V5c0-1.2-.8-2-2-2h-4c-1.2 0-2 .8-2 2v6c0 1.2.8 2 2 2h.8c0 2.2.2 4-2.8 4v3c0 1 0 1 1 1z"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  tag: '<path d="M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4z"/><circle cx="7.5" cy="7.5" r=".5"/>',
  text: '<path d="M17 6.1H3M21 12.1H3M15.1 18H3"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  listChecks: '<path d="m3 17 2 2 4-4M3 7l2 2 4-4M13 6h8M13 12h8M13 18h8"/>',
  hash: '<path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"/>',
  toggle: '<rect x="1" y="5" width="22" height="14" rx="7"/><circle cx="16" cy="12" r="3"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
};

export function iconSvg(name: string, size = 16): string {
  const body = paths[name] ?? paths.pencil;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

export function iconElement(name: string, cls: string, size = 16): HTMLElement {
  const span = document.createElement('span');
  span.className = cls;
  span.innerHTML = iconSvg(name, size);
  return span;
}

interface CalloutKind {
  icon: string;
  /** A CSS variable from themes.css that holds the color as "r, g, b", for use in rgba(). */
  color: string;
  label: string;
}

const kinds: Record<string, CalloutKind> = {
  note: { icon: 'pencil', color: 'var(--callout-blue)', get label() {
      return t('editor.icons.note');
    } },
  abstract: { icon: 'clipboard', color: 'var(--callout-cyan)', get label() {
      return t('editor.icons.abstract');
    } },
  info: { icon: 'info', color: 'var(--callout-blue)', get label() {
      return t('editor.icons.info');
    } },
  todo: { icon: 'checkCircle', color: 'var(--callout-blue)', get label() {
      return t('editor.icons.todo');
    } },
  tip: { icon: 'flame', color: 'var(--callout-cyan)', get label() {
      return t('editor.icons.tip');
    } },
  success: { icon: 'check', color: 'var(--callout-green)', get label() {
      return t('editor.icons.success');
    } },
  question: { icon: 'help', color: 'var(--callout-orange)', get label() {
      return t('editor.icons.question');
    } },
  warning: { icon: 'alert', color: 'var(--callout-orange)', get label() {
      return t('editor.icons.warning');
    } },
  failure: { icon: 'x', color: 'var(--callout-red)', get label() {
      return t('editor.icons.failure');
    } },
  danger: { icon: 'zap', color: 'var(--callout-red)', get label() {
      return t('editor.icons.danger');
    } },
  bug: { icon: 'bug', color: 'var(--callout-red)', get label() {
      return t('editor.icons.bug');
    } },
  example: { icon: 'list', color: 'var(--callout-purple)', get label() {
      return t('editor.icons.example');
    } },
  quote: { icon: 'quote', color: 'var(--callout-gray)', get label() {
      return t('editor.icons.quote');
    } },
};

const aliases: Record<string, string> = {
  summary: 'abstract',
  tldr: 'abstract',
  hint: 'tip',
  important: 'tip',
  check: 'success',
  done: 'success',
  help: 'question',
  faq: 'question',
  caution: 'warning',
  attention: 'warning',
  fail: 'failure',
  missing: 'failure',
  error: 'danger',
  cite: 'quote',
};

/** Find the callout kind for a type name. Unknown types look like a note. */
export function calloutKind(type: string): CalloutKind & { type: string } {
  const lower = type.toLowerCase();
  const key = kinds[lower] ? lower : aliases[lower] ?? 'note';
  const kind = kinds[key];
  const label = kinds[lower] || aliases[lower] ? kind.label : type.charAt(0).toUpperCase() + type.slice(1);
  return { ...kind, label: aliases[lower] ? lower.charAt(0).toUpperCase() + lower.slice(1) : label, type: key };
}
