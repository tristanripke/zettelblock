// Screenshots of the window chrome from the test page (ARCHITECTURE.md 19.7).
//
// Run the test page first (cd web; npm run dev), then: node scripts/harness-screenshots.mjs
// Optional arguments: the base URL (default http://localhost:5310) and the output folder
// (default web/harness/screenshots, which git ignores). The script needs Google Chrome and ImageMagick (magick).
//
// For each platform preset, theme and mode it opens the test page without its side panel
// (embed=1) in headless Chrome, crops the top of the window (the chrome row and the first
// lines of text), and writes <preset>-<theme>-<mode>.png. It also writes index.html, a
// gallery of all shots.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.argv[2] ?? 'http://localhost:5310';
const OUT = resolve(process.argv[3] ?? join(ROOT, 'web', 'harness', 'screenshots'));
const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const PRESETS = [
  ['windows', 'Windows'],
  ['macos', 'macOS'],
  ['linux-yaru', 'Linux GNOME (Yaru)'],
  ['linux-breeze', 'Linux KDE (Breeze)'],
  ['linux-neutral', 'Linux other (neutral, left)'],
  ['linux-system', 'Linux system title bar'],
];
const THEMES = ['blatt', 'papier', 'moos', 'tinte'];
const MODES = ['light', 'dark'];
const WIDTH = 1200;
const HEIGHT = 640;
const CROP = 150; // the 40 px chrome row and the first lines of the sample

mkdirSync(OUT, { recursive: true });
const shots = [];
for (const [preset] of PRESETS) {
  for (const theme of THEMES) {
    for (const mode of MODES) {
      const name = `${preset}-${theme}-${mode}.png`;
      const url = `${BASE}/harness.html?embed=1&platform=${preset}&theme=${theme}&mode=${mode}`;
      const profile = mkdtempSync(join(tmpdir(), 'zb-shot-'));
      const full = join(profile, 'full.png');
      try {
        execFileSync(CHROME, [
          '--headless=new',
          '--disable-gpu',
          '--hide-scrollbars',
          '--no-first-run',
          `--user-data-dir=${profile}`,
          `--window-size=${WIDTH},${HEIGHT}`,
          '--virtual-time-budget=5000',
          `--screenshot=${full}`,
          url,
        ], { stdio: 'ignore', timeout: 60_000 });
        execFileSync('magick', [full, '-crop', `${WIDTH}x${CROP}+0+0`, '+repage', join(OUT, name)], { stdio: 'ignore' });
        shots.push({ preset, theme, mode, name });
        console.log('ok', name);
      } catch (e) {
        console.log('FAIL', name, e instanceof Error ? e.message.split('\n')[0] : e);
      } finally {
        rmSync(profile, { recursive: true, force: true });
      }
    }
  }
}

// The gallery: one section per preset, one row per theme, light and dark side by side.
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const sections = PRESETS.map(([preset, label]) => {
  const rows = THEMES.map((theme) => {
    const cells = MODES.map((mode) => {
      const shot = shots.find((s) => s.preset === preset && s.theme === theme && s.mode === mode);
      return shot ? `<figure><img src="${shot.name}" alt="${esc(`${label}, ${theme}, ${mode}`)}" loading="lazy"><figcaption>${theme}, ${mode}</figcaption></figure>` : `<figure class="missing">${theme}, ${mode}: no shot</figure>`;
    });
    return `<div class="row">${cells.join('')}</div>`;
  });
  return `<section><h2>${esc(label)}</h2>${rows.join('')}</section>`;
});
writeFileSync(
  join(OUT, 'index.html'),
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Window chrome screenshots</title>
<style>
  :root { color-scheme: light dark; --bg: #f6f6f4; --text: #222; --muted: #666; --line: #ddd; }
  @media (prefers-color-scheme: dark) { :root { --bg: #1d1d1d; --text: #e6e6e6; --muted: #a0a0a0; --line: #3a3a3a; } }
  body { margin: 0; padding: 24px 16px 48px; background: var(--bg); color: var(--text); font: 14px/1.5 system-ui, sans-serif; }
  main { max-width: 1260px; margin: 0 auto; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  p { color: var(--muted); margin: 0 0 24px; }
  h2 { font-size: 16px; margin: 32px 0 12px; padding-bottom: 6px; border-bottom: 1px solid var(--line); }
  .row { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 520px), 1fr)); gap: 12px; margin-bottom: 12px; }
  figure { margin: 0; }
  img { display: block; width: 100%; height: auto; border: 1px solid var(--line); border-radius: 6px; }
  figcaption { color: var(--muted); font-size: 12px; margin-top: 4px; }
  .missing { color: #c0392b; }
</style>
</head>
<body>
<main>
<h1>Window chrome screenshots</h1>
<p>The chrome row of the test page for each platform preset, theme and mode (ARCHITECTURE.md 19.7). Made by scripts/harness-screenshots.mjs; ${shots.length} shots.</p>
${sections.join('\n')}
</main>
</body>
</html>
`,
);
console.log(`${shots.length} of ${PRESETS.length * THEMES.length * MODES.length} shots, gallery: ${join(OUT, 'index.html')}`);
