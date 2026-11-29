// Runs the checks of the test page (web/harness.html) in a headless browser and exits 1 on a failure.
//
//   npm run harness                         every check group, each on a fresh page
//   npm run harness -- --only a,b           only these groups
//   npm run harness -- --shell host-only    the Shell that the page plays: tauri (default), host-only or none
//   npm run harness -- --platform macos     the platform that the Tauri Shell plays (harness/platforms.ts):
//                                           windows (default), macos, linux-yaru, linux-breeze, linux-neutral
//                                           or linux-system
//   npm run harness -- --repeat 5           each group five times in a row, to show a flaky check (no second runs)
//   npm run harness -- --strict             no second run for a group that fails (always so with CI=true)
//   npm run harness -- --list               the names of the groups
//   npm run harness -- --verbose            the PASS lines too
//   npm run harness -- --port 5320          the port of the dev server (default 5310), for a second run beside the first
//   npm run harness -- --frame-limits       the measured frame times must stay under their limits (CI sets it). Without
//                                           it they are only reported, since a busy machine measures its load.
//
// Without a server on the port, the runner starts the dev server of web/ and stops it at the end. A group that
// fails runs once more on a fresh page: when the second run passes, the group counts as flaky and the run stays
// green, and the summary names it. KNOWN lists failures that the headless browser always shows. The page sees motion
// allowed (prefers-reduced-motion: no-preference) whatever the host is set to, and the log says what it read.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser, setMotion, sleep } from './browser.mjs';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..');
const GROUP_TIMEOUT = 180000;
/** How long the dev server and a fresh page may take to start. A cold start on a loaded machine needs more than 30 s. */
const START_TIMEOUT = 60000;

/**
 * Failures that the headless browser always shows, with the reason: { group: { reason, lines: [regex] } }. They
 * do not fail the run. Keep it empty when possible, since a real regression in such a line would hide here.
 */
const KNOWN = {};

const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] ?? '' : null;
};
const flag = (name) => args.includes(`--${name}`);
const PORT = Number(option('port') ?? 5310) || 5310;
const shell = option('shell') ?? 'tauri';
const repeat = Math.max(1, Number(option('repeat') ?? 1) || 1);
const verbose = flag('verbose');
// Repeated runs look for flaky checks, and a CI run is a gate, so a failure there always counts.
const strict = flag('strict') || repeat > 1 || process.env.CI === 'true';
const base = `http://localhost:${PORT}/harness.html`;
const query = new URLSearchParams();
if (shell !== 'tauri') query.set('shell', shell);
const platform = option('platform');
if (platform) query.set('platform', platform);
if (flag('frame-limits')) query.set('frames', 'limits');
const url = query.size ? `${base}?${query}` : base;

async function reachable() {
  try {
    return (await fetch(base, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
}

/** Start the dev server of web/ when none runs. Returns the process to stop at the end, or null. */
async function startServer() {
  if (await reachable()) return null;
  const vite = join(WEB, 'node_modules', 'vite', 'bin', 'vite.js');
  const proc = spawn(process.execPath, [vite, WEB, '--port', String(PORT), '--strictPort'], { cwd: WEB, stdio: 'ignore' });
  for (let i = 0; i < START_TIMEOUT / 250; i++) {
    await sleep(250);
    if (await reachable()) return proc;
  }
  proc.kill();
  throw new Error(`the dev server did not start on port ${PORT}`);
}

/** Load a fresh page and wait until the editor and the checks are there. */
async function freshPage(page) {
  // Mark the old document, so the wait below cannot take it for the new one.
  await page.evaluate('window.__zbOldPage = true').catch(() => undefined);
  await page.send('Page.navigate', { url });
  // The navigation returns before the new document is in place, so a first wait can start in the old one and end
  // with it. Then it starts again in the new document.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const ready = await page.evaluate(`(async () => {
        for (let i = 0; i < ${START_TIMEOUT / 100}; i++) {
          if (!window.__zbOldPage && document.readyState === 'complete' && window.harness?.checks && window.zettelblock?.active?.()) return true;
          await new Promise((r) => setTimeout(r, 100));
        }
        return false;
      })()`);
      if (!ready) throw new Error(`the test page did not get ready in ${START_TIMEOUT / 1000} s`);
      return;
    } catch (e) {
      if (!/navigated or closed|Execution context was destroyed/.test(String(e?.message ?? e))) throw e;
      await sleep(200);
    }
  }
  throw new Error('the test page kept navigating');
}

/** Run one group on a fresh page. Returns its lines, or one FAIL line for an error or a timeout. */
async function runGroup(page, name) {
  try {
    // Each group starts with motion allowed, also after a group that switched to reduced motion and failed.
    await setMotion(page.send, 'no-preference');
    await freshPage(page);
    const run = page.evaluate(`window.harness[${JSON.stringify(name)}]().then((lines) => lines.map(String))`, GROUP_TIMEOUT);
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`took longer than ${GROUP_TIMEOUT / 1000} s`)), GROUP_TIMEOUT);
    });
    try {
      return await Promise.race([run, timeout]);
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    return [`FAIL the run: ${String(e?.message ?? e).split('\n')[0]}`];
  }
}

const isKnown = (name, line) => KNOWN[name]?.lines.some((re) => re.test(line)) ?? false;
const unexpected = (name, lines) => lines.filter((l) => l.startsWith('FAIL') && !isKnown(name, l));

const server = await startServer();
let page;
let code = 0;
try {
  page = await openBrowser();
  // The motion switch of the page: a check calls zbSetMotion('reduce') or zbSetMotion('no-preference'), and the
  // runner sets the media feature over DevTools. The binding stays in place across the loads of the page.
  await page.send('Runtime.addBinding', { name: 'zbSetMotion' });
  page.on('Runtime.bindingCalled', ({ name, payload }) => {
    // A call can fail while the browser closes. The page then never reads the value, and its check says so.
    if (name === 'zbSetMotion') setMotion(page.send, payload === 'reduce' ? 'reduce' : 'no-preference').catch(() => undefined);
  });
  await freshPage(page);
  const all = await page.evaluate('window.harness.checks');
  // What the page reads for motion, so that a log shows the setting the checks ran with.
  const reduced = await page.evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches");
  if (!flag('list')) console.log(`motion: the page reads prefers-reduced-motion ${reduced ? 'reduce' : 'no-preference'}`);
  if (flag('list')) {
    console.log(all.join('\n'));
  } else {
    const only = option('only');
    const names = only ? only.split(',').map((s) => s.trim()).filter(Boolean) : all;
    const missing = names.filter((n) => !all.includes(n));
    if (missing.length) throw new Error(`no such check group: ${missing.join(', ')}`);
    const failed = [];
    const flaky = [];
    const known = [];
    for (const name of names) {
      for (let r = 1; r <= repeat; r++) {
        const start = performance.now();
        let lines = await runGroup(page, name);
        let bad = unexpected(name, lines);
        const label = repeat > 1 ? `${name} (${r}/${repeat})` : name;
        if (bad.length && !strict) {
          const again = await runGroup(page, name);
          if (!unexpected(name, again).length) {
            flaky.push(`${label}: ${bad.join(' | ')}`);
            lines = again;
            bad = [];
          }
        }
        const pass = lines.filter((l) => l.startsWith('PASS')).length;
        console.log(`${label} ${pass}/${lines.length} in ${((performance.now() - start) / 1000).toFixed(1)} s`);
        for (const l of lines) {
          if (bad.includes(l)) console.log(`  ${l}`);
          else if (l.startsWith('FAIL')) console.log(`  ${l} (known)`);
          // With --frame-limits the lines with a time limit always show, so a log keeps the measured times.
          else if (verbose || (flag('frame-limits') && l.includes('a limit here'))) console.log(`  ${l}`);
        }
        if (lines.some((l) => isKnown(name, l))) known.push(label);
        if (bad.length) failed.push(label);
      }
    }
    console.log('');
    for (const n of new Set(known.map((l) => l.replace(/ \(\d+\/\d+\)$/, '')))) console.log(`known: ${n}, ${KNOWN[n].reason}`);
    for (const f of flaky) console.log(`WARNING flaky, passed on the second run: ${f}`);
    console.log(failed.length ? `FAILED: ${failed.join(', ')}` : `All ${names.length * repeat} group runs passed (${shell}).`);
    code = failed.length ? 1 : 0;
  }
} catch (e) {
  console.log(`FAIL ${e?.message ?? e}`);
  code = 1;
} finally {
  await page?.close();
  server?.kill();
}
process.exit(code);
