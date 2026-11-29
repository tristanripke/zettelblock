// The check kit of the test page: small helpers that every check group uses.

/** The element with this id. */
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** The parts of an editor view that the format and focus checks read, without a type import of CodeMirror. */
export type EditorViewLike = {
  state: { doc: { length: number }; selection: { main: { from: number; to: number } }; sliceDoc(a: number, b: number): string };
  dispatch(spec: unknown): void;
  dom: HTMLElement;
  contentDOM: HTMLElement;
};

/**
 * Hold for `ms` as the pace of simulated input: the time between two moves of a drag, two keys of a typist, or two
 * steps of a demo that a person watches. It is never a wait for the page: use `until`, `frames` or `settle` for that.
 */
export const pace = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Resolve after `n` animation frames, so the page has drawn what the last change asked for. A hidden page draws no
 * frames, so each frame also ends after 100 ms: a group then goes on and fails at its check instead of hanging.
 */
export function frames(n = 2): Promise<void> {
  const frame = () =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 100);
      requestAnimationFrame(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  return (async () => {
    for (let i = 0; i < n; i++) await frame();
  })();
}

/**
 * Ask the runner (harness/run.mjs) to set what the page's prefers-reduced-motion media query reports, and wait until
 * the page reads it. False when the switch is missing, as on a page opened by hand, or the page never reads the value.
 */
export async function setMotion(value: 'reduce' | 'no-preference'): Promise<boolean> {
  const call = (window as unknown as { zbSetMotion?: (payload: string) => void }).zbSetMotion;
  if (!call) return false;
  call(value);
  return until(() => matchMedia('(prefers-reduced-motion: reduce)').matches === (value === 'reduce'));
}

/**
 * Wait until `ok` is true, checking every `step` ms, for at most `ms`. Returns whether it became true, so a check can
 * report a timeout instead of throwing.
 */
export async function until(ok: () => boolean, ms = 3000, step = 20): Promise<boolean> {
  const end = performance.now() + ms;
  for (;;) {
    if (ok()) return true;
    if (performance.now() >= end) return false;
    await new Promise<void>((resolve) => setTimeout(resolve, step));
  }
}
