// Widgets for the live preview.
import { syntaxTree } from '@codemirror/language';
import { EditorView, WidgetType } from '@codemirror/view';
import { docContext } from './context';
import { iconElement } from './icons';
import { openFromElement } from './links';
import { mathElement } from './math';
import { parseMixedHtml, renderInline } from './render';
import { buildSafeHtml, parseSafeHtml } from './safehtml';
import { toggleCallout } from './state';
import { zoomImage, zoomPx } from '../zoom';
import { t } from '../i18n';

/** Place the cursor at an offset from the start of a widget, and focus. */
function placeCursor(view: EditorView, dom: HTMLElement, offset: number) {
  const start = view.posAtDOM(dom);
  const pos = Math.max(0, Math.min(view.state.doc.length, start + offset));
  view.dispatch({ selection: { anchor: pos }, userEvent: 'select.pointer' });
  view.focus();
}

/** Handle a mousedown in a rendered block: open links, else reveal source. */
function blockMouseDown(view: EditorView, dom: HTMLElement, event: MouseEvent, offset: () => number) {
  if (event.button !== 0) return;
  event.preventDefault();
  if (openFromElement(view, event.target)) return;
  placeCursor(view, dom, offset());
}

// Inline image. The source stays hidden until the cursor touches it.
export class ImageWidget extends WidgetType {
  constructor(
    readonly src: string | null,
    readonly alt: string,
    readonly width: string | null,
    readonly block = false,
  ) {
    super();
  }
  eq(other: ImageWidget) {
    return other.src === this.src && other.alt === this.alt && other.width === this.width && other.block === this.block;
  }
  toDOM(view: EditorView) {
    const wrap: HTMLElement = document.createElement(this.block ? 'div' : 'span');
    wrap.className = this.block ? 'cm-image-block' : 'cm-image-wrap';
    if (!this.src) {
      wrap.appendChild(iconElement('image', 'cm-image-missing-icon'));
      wrap.appendChild(document.createTextNode(this.alt || 'Image'));
      wrap.classList.add('cm-image-missing');
      return wrap;
    }
    const img = document.createElement('img');
    img.src = this.src;
    img.alt = this.alt;
    img.draggable = false;
    if (this.width) {
      // A set width (and height) is in px at 100 %, and the content zoom scales it.
      const [w, h] = this.width.split('x');
      img.style.width = zoomPx(parseInt(w, 10));
      if (h) img.style.height = zoomPx(parseInt(h, 10));
    } else {
      zoomImage(img);
    }
    img.addEventListener('load', () => view.requestMeasure());
    img.addEventListener('error', () => {
      wrap.classList.add('cm-image-missing');
      img.remove();
      wrap.appendChild(iconElement('image', 'cm-image-missing-icon'));
      wrap.appendChild(document.createTextNode(this.alt || this.src || 'Image'));
      view.requestMeasure();
    });
    wrap.appendChild(img);
    if (!this.block) {
      wrap.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        // Put the cursor at the end of the image source to show it.
        const start = view.posAtDOM(wrap);
        const tree = syntaxTree(view.state);
        const node = tree.resolveInner(start, 1);
        let end = start;
        for (let n: typeof node | null = node; n; n = n.parent) {
          if (n.name === 'Image' || n.name === 'WikiEmbed') {
            end = n.to;
            break;
          }
        }
        view.dispatch({ selection: { anchor: end }, userEvent: 'select.pointer' });
        view.focus();
      });
    }
    return wrap;
  }
  get estimatedHeight() {
    return this.block ? 200 : -1;
  }
  ignoreEvent() {
    return true;
  }
}

// A wikilink or embed that shows only its display text.
export class LinkWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly kind: string,
    readonly target: string,
    readonly cls: string,
  ) {
    super();
  }
  eq(other: LinkWidget) {
    return other.text === this.text && other.target === this.target && other.cls === this.cls;
  }
  toDOM(view: EditorView) {
    const el = document.createElement('span');
    el.className = this.cls;
    el.textContent = this.text;
    el.dataset.linkKind = this.kind;
    el.dataset.linkTarget = this.target;
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      openFromElement(view, el);
    });
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

export class BulletWidget extends WidgetType {
  constructor(readonly depth: number) {
    super();
  }
  eq(other: BulletWidget) {
    return other.depth === this.depth;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-bullet';
    const dot = document.createElement('span');
    dot.className = `cm-bullet-dot cm-bullet-depth-${this.depth % 3}`;
    el.appendChild(dot);
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

export class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    /** The text of the task: the name of the checkbox for a screen reader. */
    readonly label = '',
  ) {
    super();
  }
  eq(other: CheckboxWidget) {
    return other.checked === this.checked && other.label === this.label;
  }
  toDOM(view: EditorView) {
    const box = document.createElement('span');
    box.className = 'cm-task-checkbox' + (this.checked ? ' is-checked' : '');
    box.setAttribute('role', 'checkbox');
    box.setAttribute('aria-checked', String(this.checked));
    if (this.label) box.setAttribute('aria-label', this.label);
    box.innerHTML =
      '<svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
    box.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const start = view.posAtDOM(box);
      const line = view.state.doc.lineAt(start);
      const rel = line.text.slice(start - line.from).search(/\[[ xX]\]/);
      if (rel < 0) return;
      const pos = start + rel + 1;
      const next = view.state.sliceDoc(pos, pos + 1) === ' ' ? 'x' : ' ';
      view.dispatch({ changes: { from: pos, to: pos + 1, insert: next }, userEvent: 'input.toggle' });
    });
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

export class InlineMathWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly display: boolean,
  ) {
    super();
  }
  eq(other: InlineMathWidget) {
    return other.src === this.src && other.display === this.display;
  }
  toDOM(view: EditorView) {
    const el = mathElement(this.src, this.display, this.display ? 'cm-math-inline cm-math-display-inline' : 'cm-math-inline');
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      placeCursor(view, el, this.display ? 2 : 1);
    });
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

/** A `<br>` in text: a line break. A block span breaks the line box and keeps CodeMirror's own line DOM intact. */
export class BrWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-br';
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

/**
 * A block of the safe HTML subset (safehtml.ts): images, a <picture> chosen by the theme, links around images and
 * centered paragraphs. A click opens a link, else shows the source.
 */
export class HtmlBlockWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly dir: string | null,
    /** A markdown paragraph with HTML tags in it (parseMixedHtml), not an HTML block. */
    readonly mixed = false,
  ) {
    super();
  }
  eq(other: HtmlBlockWidget) {
    return other.source === this.source && other.dir === this.dir && other.mixed === this.mixed;
  }
  toDOM(view: EditorView) {
    const model = (this.mixed ? parseMixedHtml(this.source, this.dir) : parseSafeHtml(this.source, this.dir)) ?? [];
    const el = buildSafeHtml(model, (src, part) => {
      const img = document.createElement('img');
      img.src = src;
      img.alt = part.alt;
      img.draggable = false;
      if (part.width) {
        img.style.width = zoomPx(part.width);
        if (part.height) img.style.height = zoomPx(part.height);
      } else {
        zoomImage(img);
      }
      img.addEventListener('load', () => view.requestMeasure());
      img.addEventListener('error', () => {
        const wrap = img.parentElement;
        img.remove();
        if (wrap && !wrap.querySelector('img')) {
          wrap.classList.add('cm-image-missing');
          wrap.textContent = part.alt || src;
        }
        view.requestMeasure();
      });
      return img;
    });
    el.addEventListener('mousedown', (e) => blockMouseDown(view, el, e, () => 1));
    return el;
  }
  get estimatedHeight() {
    return 120;
  }
  ignoreEvent() {
    return true;
  }
}

// A rendered math block. It replaces the `$$ ... $$` source.
export class MathBlockWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly preview = false,
  ) {
    super();
  }
  eq(other: MathBlockWidget) {
    return other.src === this.src && other.preview === this.preview;
  }
  toDOM(view: EditorView) {
    const el = mathElement(this.src, true, this.preview ? 'cm-math-block cm-math-preview' : 'cm-math-block');
    if (!this.preview) el.addEventListener('mousedown', (e) => blockMouseDown(view, el, e, () => 2));
    return el;
  }
  get estimatedHeight() {
    return 60;
  }
  ignoreEvent() {
    return true;
  }
}

export class CalloutIconWidget extends WidgetType {
  constructor(
    readonly icon: string,
    readonly label: string | null,
  ) {
    super();
  }
  eq(other: CalloutIconWidget) {
    return other.icon === this.icon && other.label === this.label;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-callout-head';
    el.appendChild(iconElement(this.icon, 'cm-callout-icon', 16));
    if (this.label) {
      const label = document.createElement('span');
      label.className = 'cm-callout-title cm-callout-default-title';
      label.textContent = this.label;
      el.appendChild(label);
    }
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

export class FoldWidget extends WidgetType {
  constructor(
    readonly start: number,
    readonly collapsed: boolean,
  ) {
    super();
  }
  eq(other: FoldWidget) {
    return other.collapsed === this.collapsed;
  }
  toDOM(view: EditorView) {
    const el = iconElement('chevron', 'cm-callout-fold' + (this.collapsed ? ' is-collapsed' : ''), 16);
    el.setAttribute('role', 'button');
    el.title = this.collapsed ? t('editor.widgets.expand') : t('editor.widgets.collapse');
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const line = view.state.doc.lineAt(view.posAtDOM(el));
      view.dispatch({ effects: toggleCallout.of(line.from) });
    });
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

// The language label and copy button at the top right of a code block.
export class CodeLabelWidget extends WidgetType {
  constructor(readonly lang: string) {
    super();
  }
  eq(other: CodeLabelWidget) {
    return other.lang === this.lang;
  }
  toDOM(view: EditorView) {
    const el = document.createElement('span');
    el.className = 'cm-code-label';
    if (this.lang) {
      const lang = document.createElement('span');
      lang.className = 'cm-code-lang';
      lang.textContent = this.lang;
      el.appendChild(lang);
    }
    const copy = iconElement('copy', 'cm-code-copy', 14);
    copy.title = t('editor.widgets.copy');
    copy.setAttribute('role', 'button');
    copy.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = view.posAtDOM(el);
      for (let n: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(view.state).resolveInner(pos, 1); n; n = n.parent) {
        if (n.name !== 'FencedCode') continue;
        const first = view.state.doc.lineAt(n.from);
        const last = view.state.doc.lineAt(n.to);
        const endsWithFence = /^\s*(`{3,}|~{3,})\s*$/.test(last.text) && last.number > first.number;
        const code = view.state.sliceDoc(Math.min(first.to + 1, n.to), endsWithFence ? Math.max(first.to, last.from - 1) : n.to);
        void navigator.clipboard?.writeText(code).then(() => {
          copy.classList.add('is-done');
          setTimeout(() => copy.classList.remove('is-done'), 1200);
        });
        break;
      }
    });
    el.appendChild(copy);
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

// An empty block that stands in for the hidden body of a folded callout.
export class HiddenWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const el = document.createElement('div');
    el.className = 'cm-hidden-block';
    return el;
  }
  get estimatedHeight() {
    return 0;
  }
}

/* Frontmatter properties */

interface Property {
  key: string;
  value: string | string[] | boolean;
  offset: number;
  raw: boolean;
}

function unquote(s: string): string {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
  return t;
}

export function parseFrontmatter(yaml: string): Property[] {
  const props: Property[] = [];
  const lines = yaml.split('\n');
  let offset = 0;
  let current: Property | null = null;
  for (const line of lines) {
    const keyMatch = /^([^\s#:][^:]*?):(?:\s+(.*)|\s*)$/.exec(line);
    if (keyMatch) {
      const rawValue = (keyMatch[2] ?? '').trim();
      let value: Property['value'] = unquote(rawValue);
      if (/^\[.*\]$/.test(rawValue)) {
        value = rawValue
          .slice(1, -1)
          .split(',')
          .map((v) => unquote(v))
          .filter((v) => v !== '');
      } else if (rawValue === 'true' || rawValue === 'false') {
        value = rawValue === 'true';
      } else if (rawValue === '') {
        value = [];
      }
      current = { key: keyMatch[1].trim(), value, offset, raw: false };
      props.push(current);
    } else if (current && /^\s+-\s*/.test(line) && Array.isArray(current.value)) {
      current.value.push(unquote(line.replace(/^\s+-\s*/, '')));
    } else if (current && line.trim() !== '') {
      // Nested or multi-line YAML. Show the source text as it is.
      const prev = Array.isArray(current.value) ? current.value.join(', ') : String(current.value);
      current.value = (prev ? prev + ' ' : '') + line.trim();
      current.raw = true;
    }
    offset += line.length + 1;
  }
  return props;
}

function propertyIcon(p: Property): string {
  const key = p.key.toLowerCase();
  if (key === 'tags' || key === 'tag') return 'tag';
  if (key === 'aliases' || key === 'alias') return 'listChecks';
  if (typeof p.value === 'boolean') return 'toggle';
  if (Array.isArray(p.value)) return 'listChecks';
  if (/^\d{4}-\d{2}-\d{2}/.test(p.value)) return 'calendar';
  if (/^-?\d+(\.\d+)?$/.test(p.value)) return 'hash';
  return 'text';
}

export class PropertiesWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly dir: string | null,
  ) {
    super();
  }
  eq(other: PropertiesWidget) {
    return other.source === this.source && other.dir === this.dir;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement('div');
    wrap.className = 'cm-properties';
    const heading = document.createElement('div');
    heading.className = 'cm-properties-heading';
    heading.textContent = t('editor.widgets.properties');
    wrap.appendChild(heading);
    const firstNl = this.source.indexOf('\n');
    const lastNl = this.source.lastIndexOf('\n');
    const yaml = firstNl >= 0 && lastNl > firstNl ? this.source.slice(firstNl + 1, lastNl) : '';
    const props = parseFrontmatter(yaml);
    const ctx = { dir: this.dir };
    for (const p of props) {
      const row = document.createElement('div');
      row.className = 'cm-property';
      row.dataset.offset = String(firstNl + 1 + p.offset + p.key.length + 2);
      const key = document.createElement('div');
      key.className = 'cm-property-key';
      key.appendChild(iconElement(propertyIcon(p), 'cm-property-icon', 14));
      const keyText = document.createElement('span');
      keyText.textContent = p.key;
      key.appendChild(keyText);
      const value = document.createElement('div');
      value.className = 'cm-property-value';
      const lowerKey = p.key.toLowerCase();
      if (typeof p.value === 'boolean') {
        const box = document.createElement('span');
        box.className = 'cm-task-checkbox' + (p.value ? ' is-checked' : '');
        // A yes or no property: a read-only checkbox named by its key.
        box.setAttribute('role', 'checkbox');
        box.setAttribute('aria-checked', String(p.value));
        box.setAttribute('aria-readonly', 'true');
        box.setAttribute('aria-label', p.key);
        box.innerHTML =
          '<svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
        value.appendChild(box);
      } else if (Array.isArray(p.value)) {
        if (p.value.length === 0) value.classList.add('is-empty');
        for (const item of p.value) {
          const pill = document.createElement('span');
          pill.className = lowerKey === 'tags' || lowerKey === 'tag' ? 'cm-property-pill cm-tag-pill' : 'cm-property-pill';
          if (lowerKey === 'tags' || lowerKey === 'tag') pill.textContent = item.replace(/^#/, '');
          else pill.appendChild(renderInline(item, ctx));
          value.appendChild(pill);
        }
      } else if (p.raw) {
        value.textContent = p.value;
        value.classList.add('is-raw');
      } else {
        value.appendChild(renderInline(p.value, ctx));
      }
      if (!value.childNodes.length) {
        value.textContent = t('editor.widgets.empty');
        value.classList.add('is-empty');
      }
      row.append(key, value);
      wrap.appendChild(row);
    }
    wrap.addEventListener('mousedown', (e) => {
      blockMouseDown(view, wrap, e, () => {
        const row = (e.target as Element).closest<HTMLElement>('[data-offset]');
        return row ? Number(row.dataset.offset) : 4;
      });
    });
    return wrap;
  }
  get estimatedHeight() {
    return 40 + this.source.split('\n').length * 30;
  }
  ignoreEvent() {
    return true;
  }
}

/** Read the folder of the document from the view state. */
export function docDir(view: EditorView): string | null {
  return view.state.facet(docContext).dir();
}
