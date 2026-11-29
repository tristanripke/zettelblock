import { describe, expect, it } from 'vitest';
import { fold, matchRange, searchKeywords, searchMatches } from '../src/ui/settings/search';

describe('the Settings search (19.5)', () => {
  it('ignores case and needs every word of the query', () => {
    expect(searchMatches('Show the logo', 'LOGO')).toBe(true);
    expect(searchMatches('Show the logo', 'show logo')).toBe(true);
    expect(searchMatches('Show the logo', 'show zoom')).toBe(false);
    expect(searchMatches('Show the logo', '   ')).toBe(false);
  });

  it('matches ae, oe, ue, and ss with the umlauts and ß, and plain letters with accents', () => {
    expect(fold('Größe Übersicht Ärger')).toBe('groesse uebersicht aerger');
    expect(searchMatches('Schriftgröße', 'groesse')).toBe(true);
    expect(searchMatches('Schriftgröße', 'grösse')).toBe(true);
    expect(searchMatches('Schriftgröße', 'grosse')).toBe(true);
    expect(searchMatches('Übersicht', 'ubersicht')).toBe(true);
    expect(searchMatches('Café', 'cafe')).toBe(true);
  });

  it('finds the place of a match in the source text, also across an umlaut', () => {
    expect(matchRange('Show the logo', 'logo')).toEqual([9, 13]);
    expect(matchRange('Schriftgröße', 'groesse')).toEqual([7, 12]);
    expect(matchRange('Schriftgröße', 'zoom')).toBeNull();
  });

  it('has keywords for the rows that users look for', () => {
    expect(searchMatches(searchKeywords('mode'), 'night')).toBe(true);
    expect(searchMatches(searchKeywords('zoom'), 'bigger text')).toBe(true);
    expect(searchMatches(searchKeywords('section:agents'), 'agent')).toBe(true);
    expect(searchMatches(searchKeywords('section:updates'), 'update')).toBe(true);
  });
});
