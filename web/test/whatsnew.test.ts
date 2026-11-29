import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CHANGELOG_URL, compareVersions, inlineMarkdown, notesFor, parseNotes, parsePromo, pendingPrivacyNote, promoFor, promoProblems, trackingParams, pendingPrivacyNotes, plainHighlight, PRIVACY_CHANGES_URL, PRIVACY_PAGE_URL, splitPrivacyLine, whatsNewOnStart } from '../src/whatsnew';

const EN = [
  '---',
  'version: 0.2.0',
  'date: 2026-11-15',
  'privacy_changed: false',
  'privacy_line: ""',
  '---',
  '',
  '- Line numbers beside the text, if you want them.',
  '- A **word count** at the bottom of the tab,',
  '  also for the selection.',
  '* Paste from a [web page](https://example.com) keeps `bold` and links.',
  '',
].join('\n');

const DE = EN.replace('Line numbers beside the text, if you want them.', 'Zeilennummern neben dem Text.');

const PRIVACY = [
  '---',
  'version: 0.3.0',
  "privacy_changed: true",
  "privacy_line: 'The update check now names the server country'",
  '---',
  '- One',
  '- Two',
  '- Three',
].join('\r\n');

describe('the release notes', () => {
  it('reads the front matter and the highlights as plain text', () => {
    expect(parseNotes(EN)).toEqual({
      version: '0.2.0',
      date: '2026-11-15',
      privacyChanged: false,
      privacyLine: '',
      highlights: [
        'Line numbers beside the text, if you want them.',
        'A **word count** at the bottom of the tab, also for the selection.',
        'Paste from a [web page](https://example.com) keeps `bold` and links.',
      ],
    });
  });

  it('reads a privacy change, quotes, Windows line ends and a byte order mark', () => {
    const notes = parseNotes(String.fromCharCode(0xfeff) + PRIVACY);
    expect(notes?.privacyChanged).toBe(true);
    expect(notes?.privacyLine).toBe('The update check now names the server country');
    expect(notes?.date).toBeNull();
    expect(notes?.highlights).toEqual(['One', 'Two', 'Three']);
  });

  it('refuses a file without front matter, a version, or a highlight', () => {
    expect(parseNotes('- just a list')).toBeNull();
    expect(parseNotes('---\ndate: 2026-11-15\n---\n- one')).toBeNull();
    expect(parseNotes('---\nversion: 0.2.0\n---\nNo list here.')).toBeNull();
  });

  it('splits the inline markdown of the notes: bold, code, and https links only', () => {
    expect(inlineMarkdown('**Short title.** Use `zblock set` and [the docs](https://zettelblock.app/docs/).')).toEqual([
      { kind: 'bold', text: 'Short title.' },
      { kind: 'text', text: ' Use ' },
      { kind: 'code', text: 'zblock set' },
      { kind: 'text', text: ' and ' },
      { kind: 'link', text: 'the docs', href: 'https://zettelblock.app/docs/' },
      { kind: 'text', text: '.' },
    ]);
    // Other links, HTML and italics stay text.
    expect(inlineMarkdown('[x](javascript:alert(1)) <b>y</b> *z*')).toEqual([{ kind: 'text', text: '[x](javascript:alert(1)) <b>y</b> *z*' }]);
    expect(inlineMarkdown('[x](http://example.com)')).toEqual([{ kind: 'text', text: '[x](http://example.com)' }]);
  });

  it('moves the link of a privacy line to its own row', () => {
    expect(splitPrivacyLine('Update checks now go to a new address. [Privacy notice](https://zettelblock.app/privacy/)')).toEqual({
      text: 'Update checks now go to a new address.',
      link: { text: 'Privacy notice', href: 'https://zettelblock.app/privacy/' },
    });
    expect(splitPrivacyLine('The **server** moved.')).toEqual({ text: 'The **server** moved.', link: null });
    // Only the last link moves, and an earlier one stays in the text.
    expect(splitPrivacyLine('See [one](https://a.example) and [two](https://b.example)').link?.href).toBe('https://b.example');
    expect(splitPrivacyLine('See [one](https://a.example) and [two](https://b.example)').text).toBe('See [one](https://a.example) and');
  });

  it('reads the promo slot from promo.<lang>.md', () => {
    const promo = (label: string, url: string, light = 'publishing/release-notes/spot-support-light.svg', dark = 'publishing/release-notes/spot-support-dark.svg') =>
      ['---', `image_light: ${light}`, `image_dark: ${dark}`, `button_label: ${label}`, `button_url: ${url}`, '---', '', 'Enjoying Zettelblock?', 'A second sample line.'].join('\n');
    const images = {
      '../../../publishing/release-notes/spot-support-light.svg': '/assets/light-1.svg',
      '../../../publishing/release-notes/spot-support-dark.svg': '/assets/dark-1.svg',
    };
    expect(parsePromo(promo('Support Zettelblock', 'https://zettelblock.app/support/'), images)).toEqual({
      imageLight: '/assets/light-1.svg',
      imageDark: '/assets/dark-1.svg',
      text: 'Enjoying Zettelblock? A second sample line.',
      label: 'Support Zettelblock',
      url: 'https://zettelblock.app/support/',
      ad: false,
    });
    // One image serves both themes.
    expect(parsePromo(promo('Go', 'https://x.example', 'publishing/release-notes/spot-support-light.svg', ''), images)?.imageDark).toBe('/assets/light-1.svg');
    // No https address, no label, no text, or no image in the bundled set: no promo.
    expect(parsePromo(promo('Go', 'http://x.example'), images)).toBeNull();
    expect(parsePromo(promo('Go', 'javascript:alert(1)'), images)).toBeNull();
    expect(parsePromo(promo('', 'https://x.example'), images)).toBeNull();
    expect(parsePromo('---\nbutton_label: Go\nbutton_url: https://x.example\n---\n', images)).toBeNull();
    expect(parsePromo(promo('Go', 'https://x.example', '../../secret.svg', 'other.svg'), images)).toBeNull();
    // German falls back to English.
    const files = { 'x/promo.en.md': promo('Go', 'https://x.example') };
    expect(promoFor(files, images, 'de')?.label).toBe('Go');
    expect(promoFor({}, images, 'en')).toBeNull();
  });

  it('names the problems of a promo file: format, tracking, missing parts', () => {
    const images = { '../../../publishing/release-notes/spot-support-light.svg': 'L' };
    const file = (front: string, body = 'Text.') => `---\n${front}\n---\n\n${body}`;
    const good = 'image_light: publishing/release-notes/spot-support-light.svg\nbutton_label: Go\nbutton_url: https://zettelblock.app/support/';
    expect(promoProblems(file(good), images)).toEqual([]);
    expect(promoProblems(file(good.replace('spot-support-light.svg', 'photo.png')), images)).toEqual(['image_light: only WebP or SVG images (got "publishing/release-notes/photo.png").']);
    expect(promoProblems(file(good.replace('spot-support-light', 'spot-missing')), images)[0]).toMatch(/is not in the build/);
    expect(promoProblems(file(good.replace('support/', 'support/?utm_source=app&ref=x')), images)).toEqual(['button_url has tracking parameters (utm_source). Use a plain link.']);
    expect(promoProblems(file(good, ''), images)).toEqual(['The text below the front matter is missing.']);
    expect(promoProblems(file(`${good}\nad: maybe`), images)).toEqual(['ad must be true or false (got "maybe").']);
    // A tracking link shows no promo at all, and an ad says so.
    expect(parsePromo(file(good.replace('support/', 'support/?gclid=1')), images)).toBeNull();
    expect(parsePromo(file(`${good}\nad: true`), images)?.ad).toBe(true);
    expect(parsePromo(file(good), images)?.ad).toBe(false);
    expect(trackingParams('https://x.example/?utm_campaign=a&page=2&fbclid=z')).toEqual(['utm_campaign', 'fbclid']);
  });

  it('the promo files of the build have no problem (the build stops on a wrong image or link)', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const images: Record<string, string> = {};
    // The build bundles the images next to the notes, as the glob in web/src/ui/whatsnew.ts does.
    expect(readFileSync(`${root}web/src/ui/whatsnew.ts`, 'utf8')).toContain("import.meta.glob<string>('../../../publishing/release-notes/*.{svg,webp}'");
    for (const name of readdirSync(`${root}publishing/release-notes`)) {
      if (/\.(svg|webp)$/.test(name)) images[`../../../publishing/release-notes/${name}`] = name;
    }
    const notesDir = `${root}publishing/release-notes`;
    const promos = readdirSync(notesDir).filter((n) => /^promo\.\w+\.md$/.test(n));
    for (const name of promos) expect([name, promoProblems(readFileSync(`${notesDir}/${name}`, 'utf8'), images)]).toEqual([name, []]);
    // The promo names no license, no supporter and no tip.
    for (const name of promos) expect([name, readFileSync(`${notesDir}/${name}`, 'utf8').match(/supporter|unterstützer|licen[cs]e|lizenz|\btips?\b|trinkgeld/i)?.[0] ?? null]).toEqual([name, null]);
  });

  it('reads the promo files of the first release', () => {
    const dir = fileURLToPath(new URL('../../publishing/release-notes/', import.meta.url));
    const images = {
      '../../../publishing/release-notes/spot-support-light.svg': 'L',
      '../../../publishing/release-notes/spot-support-dark.svg': 'D',
    };
    for (const lang of ['en', 'de'] as const) {
      const p = parsePromo(readFileSync(`${dir}promo.${lang}.md`, 'utf8'), images);
      expect(p?.label).toBeTruthy();
      expect(p?.url.startsWith('https://zettelblock.app/')).toBe(true);
      expect(p?.imageLight).toBe('L');
      expect(p?.imageDark).toBe('D');
    }
  });

  it('reads the release notes files of the first release', () => {
    const dir = fileURLToPath(new URL('../../publishing/release-notes/', import.meta.url));
    for (const lang of ['en', 'de'] as const) {
      const notes = parseNotes(readFileSync(`${dir}1.0.0.${lang}.md`, 'utf8'));
      expect(notes?.version).toBe('1.0.0');
      expect(notes?.highlights.length).toBeGreaterThanOrEqual(3);
      expect(notes?.highlights.length).toBeLessThanOrEqual(5);
      // Each bullet starts with a bold title.
      for (const h of notes?.highlights ?? []) expect(inlineMarkdown(h)[0].kind).toBe('bold');
    }
  });

  it('keeps the text of the marks', () => {
    expect(plainHighlight('**Bold**, *italic*, ~~old~~, ==mark==, `code`, [link](https://x.example) and ![img](a.png)')).toBe(
      'Bold, italic, old, mark, code, link and img',
    );
    expect(plainHighlight('snake_case_name and 2 * 3 * 4')).toBe('snake_case_name and 2 * 3 * 4');
    expect(plainHighlight('An _italic_ and a __bold__ word')).toBe('An italic and a bold word');
  });

  it('finds the notes of the version in the UI language, else in English', () => {
    const files = { '../../../publishing/release-notes/0.2.0.en.md': EN, '../../../publishing/release-notes/0.2.0.de.md': DE };
    expect(notesFor(files, '0.2.0', 'de')?.highlights[0]).toBe('Zeilennummern neben dem Text.');
    expect(notesFor(files, '0.2.0', 'en')?.highlights[0]).toBe('Line numbers beside the text, if you want them.');
    expect(notesFor({ 'x/0.2.0.en.md': EN }, '0.2.0', 'de')?.highlights[0]).toBe('Line numbers beside the text, if you want them.');
    expect(notesFor(files, '0.9.0', 'en')).toBeNull();
    expect(notesFor(files, null, 'en')).toBeNull();
    // A copied file that kept the old version in its front matter does not count.
    expect(notesFor({ 'x/0.4.0.en.md': EN }, '0.4.0', 'en')).toBeNull();
  });

  it('decides what a start shows', () => {
    const plain = parseNotes(EN);
    const privacy = parseNotes(PRIVACY);
    // An install, a later start, or a development build: nothing.
    expect(whatsNewOnStart(plain, null, true, false)).toBe('none');
    expect(whatsNewOnStart(null, '0.1.0', true, false)).toBe('none');
    expect(whatsNewOnStart(plain, '0.2.0', true, false)).toBe('none');
    // The first start after an update.
    expect(whatsNewOnStart(plain, '0.1.0', true, false)).toBe('full');
    expect(whatsNewOnStart(plain, '0.1.0', false, false)).toBe('none');
    // A waiting privacy note ignores the setting, and shows on later starts too.
    expect(whatsNewOnStart(privacy, '0.2.0', false, true)).toBe('privacy');
    expect(whatsNewOnStart(privacy, '0.2.0', true, true)).toBe('full');
    expect(whatsNewOnStart(privacy, null, true, true)).toBe('privacy');
  });

  it('compares versions by their numbers', () => {
    expect(compareVersions('1.10.0', '1.2.0')).toBe(1);
    expect(compareVersions('1.2', '1.2.0')).toBe(0);
    expect(compareVersions('0.9.9', '1.0.0')).toBe(-1);
    expect(compareVersions('1.0.0-beta.1', '1.0.0')).toBe(0);
  });

  it('finds the privacy note that waits, also from a version that the update skipped', () => {
    const note = (v: string, privacy: boolean) => `---\nversion: ${v}\nprivacy_changed: ${privacy}\nprivacy_line: Change in ${v}.\n---\n- One\n- Two\n- Three\n`;
    const files = { 'x/1.0.0.en.md': note('1.0.0', false), 'x/1.1.0.en.md': note('1.1.0', true), 'x/1.2.0.en.md': note('1.2.0', false), 'x/1.3.0.en.md': note('1.3.0', true) };
    // Seen 1.0.0, running 1.2.0: the change of 1.1.0 waits.
    expect(pendingPrivacyNote(files, '1.2.0', '1.0.0', 'en')?.version).toBe('1.1.0');
    // Running 1.3.0: the newest change wins.
    expect(pendingPrivacyNote(files, '1.3.0', '1.0.0', 'en')?.version).toBe('1.3.0');
    // Seen 1.1.0 (closed or read): nothing waits until 1.3.0.
    expect(pendingPrivacyNote(files, '1.2.0', '1.1.0', 'en')).toBeNull();
    // A fresh install sets seen to the installed version: nothing waits.
    expect(pendingPrivacyNote(files, '1.3.0', '1.3.0', 'en')).toBeNull();
    expect(pendingPrivacyNote(files, null, '1.0.0', 'en')).toBeNull();
    // Two unseen changes (1.1.0 and 1.3.0): the newest first, so the card can say that there were earlier ones.
    expect(pendingPrivacyNotes(files, '1.3.0', '1.0.0', 'en').map((n) => n.version)).toEqual(['1.3.0', '1.1.0']);
    expect(pendingPrivacyNotes(files, '1.3.0', '1.1.0', 'en').map((n) => n.version)).toEqual(['1.3.0']);
  });

  it('links the English and German pages of the website', () => {
    expect(CHANGELOG_URL.en).toBe('https://zettelblock.app/changelog/');
    expect(PRIVACY_PAGE_URL.de).toBe('https://zettelblock.app/de/datenschutz/');
    expect(PRIVACY_CHANGES_URL.en).toBe('https://zettelblock.app/privacy/#changes');
    expect(PRIVACY_CHANGES_URL.de).toBe('https://zettelblock.app/de/datenschutz/#changes');
  });
});
