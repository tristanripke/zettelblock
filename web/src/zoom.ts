// Zoom of the document content (ARCHITECTURE.md 11.3). Only the content of the pages zooms, not the UI. The Shell owns the value (the setting zoom,
// 0.5 to 2.0) and sends it in "settings". The page sets --zb-zoom on the root,
// and the content sizes use it in calc(): the text size, the column width,
// table sizes, and images. The tabs, menus, the edit bar, Find, Settings,
// dialogs, and the History list keep their size: the web view is not zoomed.
//
// Ctrl+wheel: the Editor turns wheel events into steps for the Shell, one step
// for each wheel notch. A fast burst (a trackpad pinch, a quick spin) gives at
// most one step in each gap.

let zoom = 1;

/** The zoom of the content: 1 is 100 %. */
export function contentZoom(): number {
  return zoom;
}

/** A zoom factor from 0.5 to 2.0, rounded to a 10 % step, or null for anything else. */
export function readZoom(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0.5 || v > 2) return null;
  return Math.round(v * 10) / 10;
}

/** Use a new zoom for the content. Returns true when the zoom changed. */
export function setContentZoom(v: unknown): boolean {
  const z = readZoom(v);
  if (z === null || z === zoom) return false;
  zoom = z;
  if (typeof document !== 'undefined') document.documentElement.style.setProperty('--zb-zoom', String(z));
  return true;
}

/** A CSS length that follows the zoom: `n` px at 100 %. */
export function zoomPx(n: number): string {
  return `calc(${n}px * var(--zb-zoom, 1))`;
}

/**
 * Give an image without a set width its natural width times the zoom. The CSS
 * rule of .zb-zoom-img reads --zb-img-w, and max-width still keeps it in the column.
 */
export function zoomImage(img: HTMLImageElement) {
  const set = () => {
    if (!img.naturalWidth) return;
    img.style.setProperty('--zb-img-w', `${img.naturalWidth}px`);
    img.classList.add('zb-zoom-img');
  };
  if (img.complete) set();
  else img.addEventListener('load', set, { once: true });
}

export class WheelZoom {
  private acc = 0;
  private lastEvent = Number.NEGATIVE_INFINITY;
  private lastStep = Number.NEGATIVE_INFINITY;

  constructor(
    /** The wheel distance in px for one step. A mouse notch is about 100 px at 100 % zoom. */
    private readonly threshold = 50,
    /** The minimum time in ms between two steps. */
    private readonly gapMs = 90,
    /** After this pause in ms, the distance count starts again. */
    private readonly idleMs = 250,
  ) {}

  /** Give +1 (zoom in), -1 (zoom out), or 0 (no step yet) for one wheel event. */
  feed(deltaY: number, deltaMode: number, now: number): -1 | 0 | 1 {
    const d = deltaMode === 1 ? deltaY * 40 : deltaMode === 2 ? deltaY * 400 : deltaY;
    if (d === 0) return 0;
    if (now - this.lastEvent > this.idleMs || Math.sign(d) !== Math.sign(this.acc)) this.acc = 0;
    this.lastEvent = now;
    this.acc += d;
    if (Math.abs(this.acc) < this.threshold || now - this.lastStep < this.gapMs) return 0;
    const step = this.acc < 0 ? 1 : -1;
    this.acc = 0;
    this.lastStep = now;
    return step;
  }
}
