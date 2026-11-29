// The transportTest group of the test page: npm run harness -- --only transportTest.
import { getPathStyle } from '../../src/paths';
import { openCalls, reportTabOrder, shellCall, ui } from '../../src/ui/store';
import { HOST_ONLY, NO_HOST, PRESET, samplePath } from '../env';
import { $, until } from '../kit';
import { redraw } from '../shell/redraw';
import { active, fakeSettings, order } from '../shell/state';
import { scrollToText, settled } from '../shell/tabs';

/** Move the last tab to the front, like a drag in the strip, and report it with tabOrder. */
export async function moveLastTabFirst() {
  const list = ui.tabs.list();
  if (list.length < 2) return;
  ui.tabs.move(list[list.length - 1].tabId, 0);
  await reportTabOrder();
  redraw.shellPanel();
}

/** Check the transport of 19.4 against the fake Shell. Returns one line for each check. */
export async function transportTest(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const rejects = async (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; message?: string }) => e);
  if (NO_HOST) {
    check(ui.host === null, 'no host message from this Shell');
    check(getPathStyle() === 'windows', 'paths keep the Windows form');
    check((await rejects(shellCall('getSettings')))?.code === 'no-shell', 'shellCall rejects at once with no-shell');
  } else if (HOST_ONLY) {
    check(ui.host?.platform === 'windows' && ui.host.fileUrlBase === 'https://file.zettelblock.local/', 'host: windows with the default file base');
    check(getPathStyle() === 'windows', 'paths keep the Windows form');
    const s = await shellCall('getSettings');
    check(typeof s.zoom === 'number' && !('updateMode' in s), 'getSettings answers, without updateMode (no updater)');
    const refused = await rejects(shellCall('windowCommand', { action: 'maximize' }));
    check(refused?.code === 'shell', 'a Shell without the window UI refuses the window methods: it draws the window itself');
    const before = fakeSettings.name;
    const bad = await rejects(shellCall('updateSettings', { zoom: 3, name: before === 'tinte' ? 'moos' : 'tinte' }));
    check(bad?.code === 'shell' && fakeSettings.name === before, 'a wrong field changes nothing (zoom 3 with a new theme)');
    check(openCalls() === 0, 'no call waits for a reply');
  } else {
    check(ui.host?.platform === PRESET.platform, `host.platform is ${PRESET.platform}`);
    check(getPathStyle() === (PRESET.platform === 'windows' ? 'windows' : 'posix'), `path form is ${getPathStyle()}`);
    check(ui.host?.fileUrlBase === PRESET.fileUrlBase, `file URL base is ${PRESET.fileUrlBase}`);
    // CodeMirror draws only the visible lines: show the sample image first, and wait until it shows and has loaded.
    const sampleImage = () => document.querySelector<HTMLImageElement>('img[data-original-src]');
    if (order.includes('sample')) {
      scrollToText('![A small diagram');
      const inView = (img: HTMLImageElement) => img.getBoundingClientRect().top >= 0 && img.getBoundingClientRect().top < innerHeight;
      await until(() => settled() && ui.tabs.activeTabId === 'sample' && !!sampleImage()?.complete && sampleImage()!.naturalWidth > 0 && inView(sampleImage()!), 5000);
    }
    const img = sampleImage();
    const expected = PRESET.fileUrlBase + encodeURIComponent(samplePath('diagram.svg'));
    check(img?.dataset.originalSrc === expected && img.complete && img.naturalWidth > 0, `the sample image has the URL ${expected} and loads`);
    const s = await shellCall('getSettings');
    check(typeof s.mode === 'string' && 'updateMode' in s, 'getSettings answers with the settings');
    const other = ui.tabs.list().find((t) => !t.active);
    if (other) {
      await shellCall('focusTab', { tabId: other.tabId });
      await until(() => settled() && active === other.tabId && ui.tabs.activeTabId === other.tabId);
      check(active === other.tabId && ui.tabs.activeTabId === other.tabId, 'focusTab: the Shell shows the tab, tabState marks it active');
    }
    await moveLastTabFirst();
    check(JSON.stringify(order) === JSON.stringify(ui.tabs.orderParams().order), 'tabOrder: the Shell takes the order of the web layer');
    const bad = await rejects(shellCall('rename', { tabId: ui.tabs.activeTabId!, name: 'a/b.md' }));
    check(bad?.code === 'shell' && /file name/.test(bad.message ?? ''), 'a Shell error arrives as ShellError with its message');
    const unknown = await rejects(shellCall('noSuchMethod' as 'getSettings'));
    check(unknown?.code === 'shell', 'an unknown method gives an error, not a hang');
    const was = ui.window.maximized;
    await shellCall('windowCommand', { action: was ? 'restore' : 'maximize' });
    await until(() => settled() && ui.window.maximized === !was && document.documentElement.hasAttribute('data-maximized') === !was);
    check(ui.window.maximized === !was && document.documentElement.hasAttribute('data-maximized') === !was, 'windowCommand changes windowState and the root attribute');
    await shellCall('windowCommand', { action: was ? 'maximize' : 'restore' });
    await until(() => settled() && ui.window.maximized === was && openCalls() === 0);
    check(openCalls() === 0, 'no call waits for a reply');
  }
  $('shell-test').textContent = out.join('\n');
  redraw.shellPanel();
  return out;
}
