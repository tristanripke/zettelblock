// Syntax colors. All colors are CSS variables from styles.css.
import { HighlightStyle, type TagStyle } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { highlightTag, mathTag, wikilinkTag } from './md/syntax';

/** Code colors: fenced code in markdown, and data and config files in plain mode (17.2). */
const codeStyles: TagStyle[] = [
  { tag: [t.keyword, t.moduleKeyword, t.controlKeyword, t.operatorKeyword], color: 'var(--code-keyword)' },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--code-string)' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: 'var(--code-comment)', fontStyle: 'italic' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--code-number)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], color: 'var(--code-function)' },
  { tag: [t.typeName, t.className, t.namespace, t.tagName], color: 'var(--code-type)' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--code-property)' },
  { tag: [t.operator, t.punctuation, t.bracket], color: 'var(--code-punctuation)' },
  { tag: [t.definition(t.variableName), t.variableName], color: 'var(--code-variable)' },
  { tag: [t.meta, t.annotation], color: 'var(--code-meta)' },
  { tag: t.invalid, color: 'var(--code-invalid)' },
];

export const markdownHighlight = HighlightStyle.define([
  { tag: t.heading, color: 'var(--heading)', fontWeight: '700' },
  // --bold and --italic exist only when the user picks a color. Else the
  // color is unset, and the text keeps the color of its parent.
  { tag: t.emphasis, fontStyle: 'italic', color: 'var(--italic)' },
  { tag: t.strong, fontWeight: '700', color: 'var(--bold)' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.link, color: 'var(--link)' },
  { tag: wikilinkTag, color: 'var(--link)' },
  { tag: t.url, color: 'var(--text-faint)' },
  { tag: t.processingInstruction, color: 'var(--text-faint)' },
  { tag: t.contentSeparator, color: 'var(--text-faint)' },
  { tag: highlightTag, class: 'cm-highlight-text' },
  { tag: mathTag, color: 'var(--math)' },
  { tag: t.monospace, fontFamily: 'var(--font-mono)' },
  ...codeStyles,
]);

/** The colors for plain mode: code colors only, no markdown styling. */
export const codeHighlight = HighlightStyle.define([
  // A section header in TOML and INI.
  { tag: t.heading, color: 'var(--code-type)', fontWeight: '600' },
  ...codeStyles,
]);
