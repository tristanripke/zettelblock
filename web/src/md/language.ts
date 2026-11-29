// The markdown language with GFM and the Zettelblock extensions.
import { commonmarkLanguage, markdown } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { parser as baseParser, GFM } from '@lezer/markdown';
import { syntaxExtensions } from './syntax';

export function markdownSupport() {
  return markdown({
    base: commonmarkLanguage,
    codeLanguages: languages,
    extensions: [GFM, ...syntaxExtensions],
    addKeymap: true,
  });
}

/** A parser without nested code languages, for small inline fragments. */
export const fragmentParser = baseParser.configure([GFM, ...syntaxExtensions]);
