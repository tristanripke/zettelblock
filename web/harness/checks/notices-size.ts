// The noticesSizeCheck group of the test page: npm run harness -- --only noticesSizeCheck.
import { FRAME_LIMITS } from '../env';
import { until } from '../kit';
import { FAKE_NOTICES, REAL_NOTICES, setNoticesText } from '../shell/calls';
import { fakeSettings } from '../shell/state';
import { settle, settled } from '../shell/tabs';
import { send } from '../shell/transport';
import { openSettings } from '../shell/window';

/**
 * The real THIRD_PARTY_NOTICES.md in About (about 400 KB). Its blocks skip their layout while off screen, and a
 * redraw of Settings reuses the drawn text instead of parsing it again. These hold on a busy machine. The times to
 * open, scroll, redraw and search, and the memory, are reported, and the times are a limit only with --frame-limits.
 */
export async function noticesSizeCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  if (!REAL_NOTICES) return ['FAIL THIRD_PARTY_NOTICES.md is not in the repository'];
  // The time of each frame: every use below is part of a time measurement, so it stays a plain frame.
  const frame = () => new Promise<number>((r) => requestAnimationFrame(() => r(performance.now())));
  const heap = () => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0;
  // The same redraw and search with About as usual, for comparison: Settings itself takes part of the time.
  const redrawTime = async () => {
    const r0 = performance.now();
    send({ type: 'settingsChanged', ...fakeSettings });
    // The page has the message and has redrawn Settings in its task, then the next frame shows it.
    await until(settled);
    await frame();
    return performance.now() - r0;
  };
  const searchTime = async () => {
    const field = document.querySelector<HTMLInputElement>('.zb-settings-search-input');
    if (!field) return -1;
    const s0 = performance.now();
    field.value = 'spell';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await frame();
    await frame();
    const took = performance.now() - s0;
    field.value = '';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    return took;
  };
  const noticesButton = () => !!document.querySelector('[data-fk="notices"]') && !!document.querySelector('.zb-settings-search-input');
  openSettings('about');
  await settle(noticesButton);
  const baseRedraw = await redrawTime();
  const baseSearch = await searchTime();
  setNoticesText(REAL_NOTICES);
  try {
    openSettings('about');
    await settle(noticesButton);
    const heapBefore = heap();
    const t0 = performance.now();
    document.querySelector<HTMLButtonElement>('[data-fk="notices"]')?.click();
    let view: HTMLElement | null = null;
    for (let i = 0; i < 200 && !view?.querySelector('.md'); i++) {
      await frame();
      view = document.querySelector<HTMLElement>('.zb-settings-notices-text');
    }
    await frame();
    const open = performance.now() - t0;
    const nodes = view?.querySelectorAll('*').length ?? 0;
    const limit = FRAME_LIMITS ? 'a limit here' : 'information only, a limit with --frame-limits';
    check(!!view && (!FRAME_LIMITS || open < 400), `the 400 KB notices open in ${open.toFixed(0)} ms (${(REAL_NOTICES.length / 1024).toFixed(0)} KB, ${nodes} elements, ${limit}: under 400 ms)`);
    // Each block lays out only near the view, so opening and scrolling do not lay out the whole text.
    const blocks = [...(view?.querySelector('.md')?.children ?? [])] as HTMLElement[];
    const lazy = blocks.filter((b) => getComputedStyle(b).contentVisibility === 'auto' && b.style.containIntrinsicSize !== '');
    check(blocks.length > 100 && lazy.length === blocks.length, `every block of the text skips its layout while off screen, with an estimated height (${lazy.length} of ${blocks.length} blocks)`);
    // Scrolling: a wheel step (100 px) per frame, and jumps through the whole text (the scrollbar dragged).
    const scroll = async (step: (i: number) => number, steps: number) => {
      const gaps: number[] = [];
      let last = await frame();
      for (let i = 1; i <= steps; i++) {
        if (view) view.scrollTop = step(i);
        const now = await frame();
        gaps.push(now - last);
        last = now;
      }
      gaps.sort((a, b) => a - b);
      return { p95: gaps[Math.floor(gaps.length * 0.95)] ?? 0, max: gaps[gaps.length - 1] ?? 0 };
    };
    const idle = await scroll(() => view?.scrollTop ?? 0, 30);
    if (view) view.scrollTop = 0;
    const wheel = await scroll((i) => i * 100, 60);
    const jumps = await scroll((i) => ((view?.scrollHeight ?? 0) * i) / 30, 30);
    check(
      !FRAME_LIMITS || wheel.p95 < idle.p95 + 20,
      `scrolling by wheel steps: 95 % of frames under ${wheel.p95.toFixed(0)} ms (an idle frame: ${idle.p95.toFixed(0)} ms), and jumps through the whole text ${jumps.p95.toFixed(0)} ms (${limit}: within 20 ms of an idle frame)`,
    );
    // A redraw of the popup (a settings change) reuses the rendered text: the same element, not a new parse.
    const drawn = document.querySelector('.zb-settings-notices-text .md');
    const redraw = await redrawTime();
    const again = document.querySelector('.zb-settings-notices-text .md');
    check(!!drawn && again === drawn, 'a redraw of Settings with the notices open keeps the drawn text, the same element');
    check(
      !!again && (!FRAME_LIMITS || redraw < baseRedraw + 120),
      `a redraw of Settings with the notices open takes ${redraw.toFixed(0)} ms (${baseRedraw.toFixed(0)} ms without, ${limit}: at most 120 ms more)`,
    );
    // The Settings search, typed while the notices are open.
    const search = await searchTime();
    check(
      search >= 0 && (!FRAME_LIMITS || search < baseSearch + 60),
      `the Settings search answers in ${search.toFixed(0)} ms with the notices open (${baseSearch.toFixed(0)} ms without, ${limit}: at most 60 ms more)`,
    );
    const grown = (heap() - heapBefore) / 1024 / 1024;
    out.push(`PASS memory: the JS heap grew by ${grown.toFixed(1)} MB while the notices were open`);
    openSettings('about');
    await settle();
    document.querySelector<HTMLButtonElement>('[data-fk="notices-back"]')?.click();
    await settle(() => !document.querySelector('.zb-settings-notices-text'));
  } finally {
    setNoticesText(FAKE_NOTICES);
  }
  return out;
}
