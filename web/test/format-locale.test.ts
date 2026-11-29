// The locale and the clock of times and dates in the page (ARCHITECTURE.md 20.2). The locale is the system's when its
// language is the UI language, else the UI language. The clock has 12 hours with AM and PM when the UI language is
// English and so is the system's region, or the region is not known, and 24 hours in every other case. Every case
// sets both, so no case depends on the locale of the machine that runs it.
import { afterEach, describe, expect, it } from 'vitest';
import { clockTime } from '../src/editbar';
import { dateTime, formatLocale, hourCycle, setLanguage, setSystemLocale } from '../src/i18n';

// 09:30 and 21:05 local time, as the bar shows a change made then.
const morning = new Date(2026, 10, 12, 9, 30).getTime();
const evening = new Date(2026, 10, 12, 21, 5).getTime();

afterEach(() => {
  setSystemLocale(null);
  setLanguage('en');
});

describe('the locale and the clock of times and dates', () => {
  const cases: [system: string | null, ui: 'en' | 'de', locale: string, morning: string, evening: string][] = [
    ['en-US', 'en', 'en-US', '09:30 AM', '09:05 PM'],
    ['en-GB', 'en', 'en-GB', '09:30 am', '09:05 pm'],
    ['en-AU', 'en', 'en-AU', '09:30 am', '09:05 pm'],
    ['de-DE', 'en', 'en', '09:30', '21:05'],
    ['fr-FR', 'en', 'en', '09:30', '21:05'],
    ['de-DE', 'de', 'de-DE', '09:30', '21:05'],
    ['en-US', 'de', 'de', '09:30', '21:05'],
    ['en-GB', 'de', 'de', '09:30', '21:05'],
    ['de_AT.UTF-8', 'de', 'de-AT', '09:30', '21:05'],
    [null, 'en', 'en', '09:30 AM', '09:05 PM'],
    [null, 'de', 'de', '09:30', '21:05'],
    ['no locale at all', 'en', 'en', '09:30 AM', '09:05 PM'],
    ['no locale at all', 'de', 'de', '09:30', '21:05'],
  ];
  for (const [system, ui, locale, am, pm] of cases) {
    it(`shows ${am} and ${pm} in ${locale} for the UI language ${ui} on the system ${system ?? '(none)'}`, () => {
      setSystemLocale(system);
      setLanguage(ui);
      expect(formatLocale()).toBe(locale);
      // Intl puts a no-break space before AM and PM.
      expect([clockTime(morning), clockTime(evening)].map((s) => s.replace(/\s/g, ' '))).toEqual([am, pm]);
    });
  }

  it('gives the date and time of the last update check with the same clock, and the region keeps its date order', () => {
    const at = (system: string | null, ui: 'en' | 'de') => {
      setSystemLocale(system);
      setLanguage(ui);
      return [hourCycle(), dateTime(evening).replace(/\s/g, ' ')];
    };
    expect(at('en-GB', 'en')).toEqual(['h12', '12/11/2026, 9:05:00 pm']);
    expect(at('en-US', 'en')).toEqual(['h12', '11/12/2026, 9:05:00 PM']);
    expect(at('de-DE', 'en')).toEqual(['h23', '11/12/2026, 21:05:00']);
    expect(at('de-DE', 'de')).toEqual(['h23', '12.11.2026, 21:05:00']);
    expect(at('en-US', 'de')).toEqual(['h23', '12.11.2026, 21:05:00']);
  });
});
