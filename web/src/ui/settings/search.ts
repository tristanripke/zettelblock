// The Settings search (ARCHITECTURE.md 19.5). The popup draws the
// real sections and this module filters their rows, so each result is the live control.
//
// Matching: case does not matter, and every word of the query must occur. ae, oe, ue, and ss match
// ä, ö, ü, and ß, and a letter with an accent matches the plain letter. The keywords of a row come
// from the catalog (settings.search.*) in the UI language and in English, so an English term always
// finds its row.
import { keyActionMatches } from './model';
import { t, textIn } from '../../i18n';

/**
 * The catalog key of the extra words for a row (its `data-row` key), a group (`group:` and its data-group id),
 * or a section (`section:` and its id). The label, the help text, the group name, and the section
 * name are in the index anyway.
 */
export const SEARCH_KEYWORD_KEYS: Readonly<Record<string, string>> = {
  mode: 'settings.search.dark_night_light_day_system',
  theme: 'settings.search.look_style_colors_paper_font',
  leaf: 'settings.search.logo_leaf_icon_title_bar',
  colors: 'settings.search.links_headings_bold_italic_highlight',
  flash: 'settings.search.agent_changes_highlight_flash_duration',
  zoom: 'settings.search.font_size_bigger_text_smaller',
  width: 'settings.search.column_line_length_text_width',
  full: 'settings.search.full_width_column_wide',
  formatbar: 'settings.search.formatting_bold_italic_link_toolbar',
  linenumbers: 'settings.search.line_numbers_gutter_rows',
  wordcount: 'settings.search.word_count_character_count_statistics',
  renderhtml: 'settings.search.html_render_format_tags',
  whatsnew: 'settings.search.whats_new_release_notes_changelog',
  'whatsnew-open': 'settings.search.whats_new_release_notes_changelog',
  spell: 'settings.search.spelling_spell_check_dictionary_typos',
  languages: 'settings.search.language_dictionary_english_german',
  language: 'settings.search.language_ui_language_translation_english',
  words: 'settings.search.dictionary_personal_words_ignore_add',
  sheet: 'settings.search.new_file_new_tab_untitled',
  'update-mode': 'settings.search.update_automatic_notify_manual_online',
  updates: 'settings.search.update_check_for_updates_download',
  version: 'settings.search.version_release_build',
  license: 'settings.search.license_open_source_terms',
  website: 'settings.search.website_homepage_zettelblock_app',
  'thank-you-note': 'settings.search.thank_you_note',
  privacy: 'settings.search.privacy_data_online_policy',
  notices: 'settings.search.third_party_licenses_open_source',
  'perm:all': 'settings.search.agent_permissions_allow_turn_all',
  'perm:arrange': 'settings.search.panes_split_arrange',
  'perm:keymap': 'settings.search.shortcuts_keyboard_keys_chords',
  'perm:theme': 'settings.search.mode_dark_light_look',
  'perm:set': 'settings.search.settings_change_settings',
  'section:agents': 'settings.search.agent_ai_assistant_claude_codex',
  'section:permissions': 'settings.search.agent_ai_allow_block_refuse',
  'section:keyboard': 'settings.search.shortcuts_keyboard_keys_hotkeys_key',
  'section:updates': 'settings.search.update_upgrade_version',
  'section:files': 'settings.search.files_file_types_extensions_new',
  'section:spell': 'settings.search.spelling_dictionary',
  'group:file-types': 'settings.search.extensions_csv_tsv_log_json',
  'group:other-agents': 'settings.search.mcp_agents_md_skill_copy',
};

const SPECIAL: Readonly<Record<string, string>> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss', ẞ: 'ss' };

/**
 * Fold a text for matching, with the source index of each folded character. `umlaut` writes
 * ä as "ae", and without it ä is "a". Both fold ß to "ss" and remove other accents.
 */
export function foldWithMap(text: string, umlaut: boolean): { text: string; map: number[] } {
  let out = '';
  const map: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const lower = text[i].toLowerCase();
    const piece = (umlaut ? SPECIAL[lower] : lower === 'ß' || lower === 'ẞ' ? 'ss' : undefined) ?? lower.normalize('NFD').replace(/\p{M}/gu, '');
    for (const c of piece) {
      out += c;
      map.push(i);
    }
  }
  map.push(text.length);
  return { text: out, map };
}

export function fold(text: string, umlaut = true): string {
  return foldWithMap(text, umlaut).text;
}

/** The words of a query, folded both ways. */
function queryWords(query: string): { a: string; b: string }[] {
  return query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => ({ a: fold(w, true), b: fold(w, false) }));
}

/** True when every word of the query occurs in the text. An empty query matches nothing. */
export function searchMatches(text: string, query: string): boolean {
  const words = queryWords(query);
  if (words.length === 0) return false;
  const a = fold(text, true);
  const b = fold(text, false);
  return words.every((w) => a.includes(w.a) || b.includes(w.b));
}

/** The place of the first query word in `text` (source indexes), for the highlight. */
export function matchRange(text: string, query: string): [number, number] | null {
  for (const w of queryWords(query)) {
    for (const [umlaut, word] of [
      [true, w.a],
      [false, w.b],
    ] as const) {
      const f = foldWithMap(text, umlaut);
      const at = f.text.indexOf(word);
      if (at >= 0 && word) return [f.map[at], f.map[at + word.length - 1] + 1];
    }
  }
  return null;
}

/** Mark the first match in the text of `el` (a label) with a <mark>. */
function highlight(el: Element | null, query: string) {
  if (!el) return;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const range = matchRange(node.data, query);
    if (!range) continue;
    const middle = node.splitText(range[0]);
    middle.splitText(range[1] - range[0]);
    const mark = document.createElement('mark');
    mark.className = 'zb-settings-mark';
    middle.replaceWith(mark);
    mark.append(middle);
    return;
  }
}

/** The extra words of a row, a group, or a section: in the UI language and in English. */
export function searchKeywords(key: string | undefined): string {
  const k = key ? SEARCH_KEYWORD_KEYS[key] : undefined;
  if (!k) return '';
  const here = t(k);
  const english = textIn('en', k);
  return here === english ? here : `${here}, ${english}`;
}
const keywords = searchKeywords;

/** The text of a row for the index: its label and help, not the words on its buttons. */
function rowText(row: HTMLElement): string {
  const text = row.querySelector(':scope > .zb-settings-row-text')?.textContent ?? row.querySelector('.zb-settings-label')?.textContent ?? '';
  return `${text} ${keywords(row.dataset.row)}`;
}

export interface SectionResult {
  /** The number of rows (or whole groups) that match. */
  count: number;
  /** The `data-row` key of the first matching row, for the highlight in the section. */
  firstRow: string | null;
}

/**
 * Filter one drawn section for the query: hide what does not match, open a closed area (Advanced)
 * with a match, and mark the matches. A match on the section name or a group name shows all of it.
 */
export function filterSection(root: HTMLElement, sectionId: string, sectionTitle: string, query: string): SectionResult {
  const result: SectionResult = { count: 0, firstRow: null };
  const sectionHit = searchMatches(`${sectionTitle} ${keywords(`section:${sectionId}`)}`, query);
  // The tools of the Shortcuts list (its own filter, Reset all, the help) are not results.
  for (const el of root.querySelectorAll<HTMLElement>('.zb-settings-actions-top, .zb-settings-row-errors, .zb-settings-search-empty, .zb-settings-search-count')) el.hidden = true;
  const groups = [...root.querySelectorAll<HTMLElement>('.zb-settings-group')];
  for (const g of groups) {
    const name = g.getAttribute('aria-label') ?? '';
    // The keywords of a group come by its id (data-group), the same in every UI language.
    const groupHit = sectionHit || searchMatches(`${name} ${keywords(g.dataset.group ? `group:${g.dataset.group}` : undefined)}`, query);
    const rows = [...g.querySelectorAll<HTMLElement>('.zb-settings-row:not(.zb-settings-row-errors), .zb-settings-key-row')].filter((r) => r.closest('.zb-settings-group') === g);
    let shown = 0;
    for (const r of rows) {
      const isKey = r.classList.contains('zb-settings-key-row');
      const hit = groupHit || (isKey ? keyActionMatches(r.dataset.label ?? '', r.dataset.chord || null, query) || searchMatches(r.dataset.label ?? '', query) : searchMatches(rowText(r), query));
      r.hidden = !hit;
      if (!hit) continue;
      shown++;
      result.firstRow ??= r.dataset.row ?? null;
      if (!groupHit) highlight(r.querySelector(isKey ? '.zb-settings-key-label' : '.zb-settings-label'), query);
    }
    // Other parts of a group (a table, a copy block, help text) show with a match on the group.
    for (const child of g.children) {
      if (child instanceof HTMLElement && !child.matches('.zb-settings-group-title, .zb-settings-row, .zb-settings-keylist, .zb-settings-actions-top, .zb-settings-row-errors, .zb-settings-search-empty, .zb-settings-search-count')) {
        child.hidden = !groupHit;
      }
    }
    if (groupHit && rows.length === 0) shown = 1;
    g.hidden = shown === 0;
    result.count += shown;
  }
  // A closed area (Advanced) or fold opens when it holds a match, and hides when it holds none.
  for (const d of root.querySelectorAll<HTMLDetailsElement>('details')) {
    const summary = d.querySelector(':scope > summary')?.textContent ?? '';
    const own = sectionHit || searchMatches(summary, query);
    const inner = [...d.querySelectorAll<HTMLElement>('.zb-settings-group')].some((g) => !g.hidden);
    if (own && !inner) for (const g of d.querySelectorAll<HTMLElement>('.zb-settings-group')) g.hidden = false;
    d.hidden = !own && !inner;
    if (!d.hidden) d.open = true;
    if (own && d.querySelectorAll('.zb-settings-group').length === 0) result.count += 1;
  }
  return result;
}
