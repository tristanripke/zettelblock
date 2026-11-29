// A headless Chrome (or Edge) for the scripts of the test page, driven over the DevTools protocol.
//
//   ZB_CHROME=<path to chrome or msedge>   (default: Chrome, else Edge, at the usual install paths)
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BROWSERS = [
  process.env.ZB_CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/microsoft-edge',
].filter(Boolean);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The path of the first browser that exists, or null. */
export function findBrowser() {
  return BROWSERS.find((p) => existsSync(p)) ?? null;
}

/**
 * End a browser that a script started, and delete its temporary profile. The helper processes of the browser hold
 * files of the profile for a short time after the main process ends. So the delete waits for the exit, and it tries
 * again for a few seconds before it gives up with a warning.
 */
export async function endBrowser(proc, profile) {
  if (proc.exitCode === null && proc.signalCode === null) {
    const exited = new Promise((resolve) => proc.once('exit', resolve));
    proc.kill();
    await Promise.race([exited, sleep(5000)]);
  }
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch (err) {
    console.warn(`the browser profile ${profile} could not be deleted: ${err.message}`);
  }
}

/** Set what the page's prefers-reduced-motion media query reports: 'reduce' or 'no-preference'. */
export function setMotion(send, value) {
  return send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
}

/**
 * Start a headless browser with a fresh profile and connect to its page. Returns `send` (one protocol call),
 * `evaluate` (an expression in the page, awaited, its value returned), `on` (a handler for a protocol event) and
 * `close`.
 */
export async function openBrowser({ width = 1400, height = 900, focus = true } = {}) {
  const path = findBrowser();
  if (!path) throw new Error('no Chrome or Edge found (set ZB_CHROME)');
  const profile = mkdtempSync(join(tmpdir(), 'zb-harness-'));
  // Port 0: the browser picks a free port and writes it to DevToolsActivePort, so parallel runs never collide.
  const proc = spawn(path, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let target;
  for (let i = 0; i < 80 && !target; i++) {
    await sleep(250);
    try {
      const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim();
      target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
    } catch {
      // The browser is still starting.
    }
  }
  if (!target) {
    await endBrowser(proc, profile);
    throw new Error(`the browser did not open its debugging port (${path})`);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('no connection to the browser'));
  });
  let seq = 0;
  const waiting = new Map();
  /** The handlers of protocol events, by method. */
  const handlers = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) {
      waiting.get(m.id)(m);
      waiting.delete(m.id);
    } else if (m.method) {
      for (const h of handlers.get(m.method) ?? []) h(m.params);
    }
  };
  /** Call `handler` with the parameters of each protocol event `method`. */
  const on = (method, handler) => handlers.set(method, [...(handlers.get(method) ?? []), handler]);
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const n = ++seq;
      waiting.set(n, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const evaluate = async (expression, timeout = 180000) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  await send('Page.enable');
  await send('Runtime.enable');
  // A headless page has no window focus, and the editor needs it for its focus state.
  if (focus) await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined);
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  // The page sees motion allowed, whatever the host is set to: a host with animations off (as Windows Server is by
  // default) would make the browser report reduced motion, and the checks of the slides and fades would have nothing
  // to read.
  await setMotion(send, 'no-preference');
  const close = async () => {
    ws.close();
    await endBrowser(proc, profile);
  };
  return { send, evaluate, on, close };
}
