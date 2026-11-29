// A sample promo for the What's new card, in the promo format of the release notes. The page and the checks use it
// when the build has no promo files of its own. The cup is a placeholder drawing, and the texts say so.

const SAMPLE_PROMO_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">',
  '<path d="M44 22c-4 6 4 10 0 16M60 18c-4 6 4 10 0 16M76 22c-4 6 4 10 0 16" fill="none" stroke="#9a8f80" stroke-width="3" stroke-linecap="round"/>',
  '<path d="M28 46h64v26a26 26 0 0 1-26 26h-12a26 26 0 0 1-26-26z" fill="#6f9b6a"/>',
  '<path d="M92 54h6a12 12 0 0 1 0 24h-8" fill="none" stroke="#6f9b6a" stroke-width="6"/>',
  '<path d="M20 102h80" stroke="#9a8f80" stroke-width="4" stroke-linecap="round"/>',
  '</svg>',
].join('');
/** The promo format: promo.<lang>.md with front matter. */
const samplePromo = (label: string, url: string, text: string) =>
  ['---', 'image_light: x/promo-sample.svg', 'image_dark: x/promo-sample.svg', `button_label: ${label}`, `button_url: ${url}`, '---', '', text].join('\n');
export const SAMPLE_PROMO = {
  files: {
    'x/promo.en.md': samplePromo('Support Zettelblock', 'https://zettelblock.app/support/', 'Sample text for the check: this line stands in for the promo text. The button opens the website.'),
    'x/promo.de.md': samplePromo('Zettelblock unterstützen', 'https://zettelblock.app/de/unterstuetzen/', 'Beispieltext für die Prüfung: diese Zeile steht für den Text der Aktion.'),
  },
  images: { 'x/promo-sample.svg': `data:image/svg+xml,${encodeURIComponent(SAMPLE_PROMO_SVG)}` },
};
