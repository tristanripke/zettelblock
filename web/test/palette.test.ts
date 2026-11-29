import { describe, expect, it } from 'vitest';
import { composite, cssColorToHex, parseCssColor, toHex } from '../src/palette';

describe('parseCssColor', () => {
  it('reads the formats that Chromium computes', () => {
    expect(parseCssColor('rgb(138, 92, 245)')).toEqual([138, 92, 245, 1]);
    expect(parseCssColor('rgba(255, 208, 0, 0.38)')).toEqual([255, 208, 0, 0.38]);
    expect(parseCssColor('rgb(1 2 3 / 50%)')).toEqual([1, 2, 3, 0.5]);
    expect(parseCssColor('color(srgb 1 0.5 0)')).toEqual([255, 127.5, 0, 1]);
    expect(parseCssColor('color(srgb 0 0 1 / 0.25)')).toEqual([0, 0, 255, 0.25]);
    expect(parseCssColor('#abc')).toEqual([170, 187, 204, 1]);
    expect(parseCssColor('#11223380')?.[3]).toBeCloseTo(128 / 255);
  });

  it('gives null for other values', () => {
    expect(parseCssColor('hsl(258, 88%, 66%)')).toBeNull();
    expect(parseCssColor('')).toBeNull();
    expect(parseCssColor('rgb(1, 2)')).toBeNull();
  });
});

describe('hex conversion', () => {
  it('formats #rrggbb with rounding and clamping', () => {
    expect(toHex([138, 92, 245, 1])).toBe('#8a5cf5');
    expect(toHex([127.5, 0.4, 300, 1])).toBe('#8000ff');
    expect(toHex([-4, 15, 16, 1])).toBe('#000f10');
  });

  it('puts a transparent color over the backdrop', () => {
    expect(composite([0, 0, 0, 0.5], [255, 255, 255, 1])).toEqual([127.5, 127.5, 127.5, 1]);
    expect(cssColorToHex('rgba(0, 0, 0, 0.5)')).toBe('#808080');
    expect(cssColorToHex('rgba(255, 255, 255, 0.1)', [30, 30, 30, 1])).toBe('#353535');
    expect(cssColorToHex('rgb(30, 30, 30)')).toBe('#1e1e1e');
    expect(cssColorToHex('nonsense')).toBeNull();
  });
});
