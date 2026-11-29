// A fake Shell spell checker for the harness (ARCHITECTURE.md 16). Each
// "language" reports a word when the word is in its list of errors. A word
// is an error only when every chosen language reports it, like in the Shell.
// The lists are small: they hold the deliberate misspellings of the samples
// and some words of the other language, so a German word is fine when German
// is on.

export const LANGUAGES = ['en-US', 'de-DE'] as const;
export type Lang = (typeof LANGUAGES)[number];

const MISSPELLED: Record<string, string[]> = {
  wrold: ['world', 'would'],
  teh: ['the', 'tea', 'ten'],
  recieve: ['receive'],
  seperate: ['separate'],
  definately: ['definitely'],
  occured: ['occurred'],
  somthing: ['something'],
  lable: ['label', 'able', 'table'],
  quikc: ['quick'],
  fehlre: ['Fehler'],
  nciht: ['nicht'],
  vielleict: ['vielleicht'],
  wörterbüch: ['Wörterbuch'],
  tippfeler: ['Tippfehler'],
};

/** Words that only one language knows: the other one reports them. */
const ONLY: Record<Lang, string[]> = {
  'en-US': ['the', 'and', 'with', 'spelling', 'checker', 'words', 'some', 'this', 'paragraph', 'has', 'mistakes', 'deliberate'],
  'de-DE': ['der', 'die', 'das', 'und', 'mit', 'ein', 'eine', 'dieser', 'absatz', 'hat', 'wörter', 'rechtschreibung', 'ist', 'auch', 'zwei'],
};

export class FakeSpell {
  languages = new Set<Lang>(LANGUAGES);
  words = new Set<string>();
  ignored = new Set<string>();

  private reports(lang: Lang, word: string): boolean {
    const w = word.toLowerCase();
    if (w in MISSPELLED) return true;
    const other = lang === 'en-US' ? 'de-DE' : 'en-US';
    return ONLY[other].includes(w);
  }

  isError(word: string): boolean {
    if (this.words.has(word) || this.ignored.has(word) || this.languages.size === 0) return false;
    for (const lang of this.languages) if (!this.reports(lang, word)) return false;
    return true;
  }

  check(text: string): { start: number; length: number }[] {
    const out: { start: number; length: number }[] = [];
    for (const m of text.matchAll(/[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu)) {
      if (this.isError(m[0])) out.push({ start: m.index ?? 0, length: m[0].length });
    }
    return out;
  }

  suggest(word: string): string[] {
    const list = MISSPELLED[word.toLowerCase()] ?? [];
    const cap = word[0] && word[0] === word[0].toUpperCase();
    return list.map((s) => (cap ? s[0].toUpperCase() + s.slice(1) : s)).slice(0, 8);
  }
}
