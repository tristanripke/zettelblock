/**
 * The license of Zettelblock, bundled at build time (MIT). About shows it
 * inside Settings, so it reads offline and in every Shell, and it is always the text of the same commit.
 */
export const LICENSE_TEXT: string =
  Object.values(import.meta.glob<string>('../../../../LICENSE.md', { query: '?raw', import: 'default', eager: true }))[0] ?? '';
