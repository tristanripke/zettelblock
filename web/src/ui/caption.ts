// Snap layouts on Windows 11 (ARCHITECTURE.md 18.3.8, 19.4). The Shell puts
// a native child window over the maximize button, so Windows shows the snap
// layout flyout on hover. The page tells the Shell where the button is
// (`captionRect`, CSS px of the page) and draws the hover and pressed look
// from `captionHover`, because :hover and click never reach the button under
// the child window. The Shell does the click itself.
import { post } from '../bridge';
import { ui } from './store';

type Rect = { x: number; y: number; width: number; height: number };

/** The last rect sent, as JSON. It starts as "null", so a null goes out only after a real rect. */
let lastSent = 'null';
let hover = false;
let pressed = false;
let listening = false;

const round = (n: number) => Math.round(n * 100) / 100;

function button(): HTMLElement | null {
  if (!ui.chromeActive || ui.host?.platform !== 'windows') return null;
  return document.querySelector<HTMLElement>('.zb-controls-windows .zb-control-maximize');
}

/** The rect of the maximize button now, or null when it is not there. */
export function captionRect(): Rect | null {
  const r = button()?.getBoundingClientRect();
  if (!r || r.width === 0 || r.height === 0) return null;
  return { x: round(r.left), y: round(r.top), width: round(r.width), height: round(r.height) };
}

/**
 * Watch the chrome row: the buttons on the right move when the row changes
 * width (a window resize, a zoom change, maximize, a panel beside the page).
 */
export function watchCaptionRow(row: HTMLElement) {
  new ResizeObserver(() => reportCaptionRect()).observe(row);
}

/** Send `captionRect` when the button appeared, moved, changed size, or went away. Call it after each render. */
export function reportCaptionRect() {
  if (!listening) {
    listening = true;
    // getBoundingClientRect computes the new layout at once, so the resize event can measure directly.
    window.addEventListener('resize', () => reportCaptionRect());
  }
  applyLook();
  if (!ui.chromeActive) return;
  const rect = captionRect();
  const json = JSON.stringify(rect);
  if (json === lastSent) return;
  lastSent = json;
  post({ type: 'captionRect', button: 'maximize', rect });
}

/** The Shell saw the pointer over the button, or a press on it. */
export function onCaptionHover(msg: { button?: unknown; hover?: unknown; pressed?: unknown }) {
  if (msg.button !== undefined && msg.button !== 'maximize') return;
  hover = msg.hover === true;
  pressed = msg.pressed === true;
  applyLook();
}

/** The look of :hover and :active, as classes, on the current button (the row draws it again often). */
function applyLook() {
  const el = button();
  el?.classList.toggle('is-hover', hover);
  el?.classList.toggle('is-pressed', pressed);
}
