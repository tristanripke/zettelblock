// @vitest-environment happy-dom
// The press that hands the window to the system (windowPress in src/ui/chrome.ts, ARCHITECTURE.md 19.2, 19.3). A
// mouse press starts on mousedown, so each press starts a move, also when the page never saw the release of the press
// before: on Linux the window manager takes the pointer for the move, and WebKitGTK then fires no pointerdown for the
// next press. Chromium cannot lose that release, so this test pins only the page's side: which event starts, that each
// press starts, and that the press selects no text.
import { describe, expect, it } from 'vitest';
import { windowPress } from '../src/ui/chrome';

function area() {
  const starts: string[] = [];
  const el = document.body.appendChild(document.createElement('div'));
  for (const [type, fn] of Object.entries(windowPress((e) => starts.push(`${e.type} ${e.detail}`)))) el.addEventListener(type, fn);
  const press = (type: 'mousedown' | 'pointerdown', init: MouseEventInit & { pointerType?: string } = {}) => {
    const e = type === 'mousedown' ? new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init }) : new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse', ...init });
    el.dispatchEvent(e);
    return e.defaultPrevented;
  };
  return { starts, press };
}

describe('a press that moves or resizes the window', () => {
  it('starts on every mouse press, also on two presses with no release between them', () => {
    const { starts, press } = area();
    expect([press('mousedown', { detail: 1 }), press('mousedown', { detail: 1 })]).toEqual([true, true]);
    expect(starts).toEqual(['mousedown 1', 'mousedown 1']);
  });

  it('does not start a second time from the pointerdown of a mouse press', () => {
    const { starts, press } = area();
    expect(press('pointerdown')).toBe(false);
    expect(starts).toEqual([]);
  });

  it('starts a touch or pen press on pointerdown and keeps its compatibility mouse events away', () => {
    const { starts, press } = area();
    expect([press('pointerdown', { pointerType: 'touch' }), press('pointerdown', { pointerType: 'pen' })]).toEqual([true, true]);
    expect(starts).toEqual(['pointerdown 0', 'pointerdown 0']);
  });

  it('leaves the right and the middle button to their own events', () => {
    const { starts, press } = area();
    expect([press('mousedown', { button: 2 }), press('mousedown', { button: 1 }), press('pointerdown', { pointerType: 'touch', button: 2 })]).toEqual([false, false, false]);
    expect(starts).toEqual([]);
  });
});
