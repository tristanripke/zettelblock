import { describe, expect, it } from 'vitest';
import { contentZoom, readZoom, setContentZoom, WheelZoom, zoomPx } from '../src/zoom';

describe('WheelZoom', () => {
  it('gives one step for each mouse notch', () => {
    const z = new WheelZoom();
    expect(z.feed(-100, 0, 0)).toBe(1);
    expect(z.feed(-100, 0, 200)).toBe(1);
    expect(z.feed(100, 0, 400)).toBe(-1);
  });

  it('gives one step for a large notch (low zoom gives large pixel deltas)', () => {
    const z = new WheelZoom();
    expect(z.feed(-400, 0, 0)).toBe(1);
    expect(z.feed(0, 0, 10)).toBe(0);
  });

  it('counts lines and pages', () => {
    const z = new WheelZoom();
    expect(z.feed(3, 1, 0)).toBe(-1);
    expect(z.feed(-1, 2, 500)).toBe(1);
  });

  it('adds small trackpad deltas until a step', () => {
    const z = new WheelZoom();
    const steps = [-10, -10, -10, -10, -10].map((d, i) => z.feed(d, 0, i * 8));
    expect(steps).toEqual([0, 0, 0, 0, 1]);
  });

  it('coalesces a fast burst into at most one step for each gap', () => {
    const z = new WheelZoom();
    const steps: number[] = [];
    for (let t = 0; t < 180; t += 10) steps.push(z.feed(-60, 0, t));
    expect(steps.filter((s) => s !== 0)).toEqual([1, 1]);
  });

  it('starts again after a pause or a change of direction', () => {
    const z = new WheelZoom();
    expect(z.feed(-30, 0, 0)).toBe(0);
    expect(z.feed(-30, 0, 1000)).toBe(0);
    expect(z.feed(30, 0, 1010)).toBe(0);
    expect(z.feed(30, 0, 1020)).toBe(-1);
  });
});

describe('content zoom (11.3)', () => {
  it('reads a zoom from 0.5 to 2.0 in 10 % steps', () => {
    expect(readZoom(1.25)).toBe(1.3);
    expect(readZoom(0.5)).toBe(0.5);
    expect(readZoom(2.1)).toBeNull();
    expect(readZoom('1')).toBeNull();
    expect(readZoom(Number.NaN)).toBeNull();
  });

  it('changes only for a new good value', () => {
    expect(setContentZoom(1.5)).toBe(true);
    expect(setContentZoom(1.5)).toBe(false);
    expect(setContentZoom(9)).toBe(false);
    expect(contentZoom()).toBe(1.5);
    setContentZoom(1);
  });

  it('writes content sizes as px at 100 % times the zoom', () => {
    expect(zoomPx(120)).toBe('calc(120px * var(--zb-zoom, 1))');
  });
});
