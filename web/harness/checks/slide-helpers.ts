// Readings of the edit bar's slide that the slide check groups share. They read what shows, so they hold for a slide
// that changes the bar's height in each frame and for one that moves the bar and the text by a transform.
import type { EditorView } from '@codemirror/view';

/**
 * The animations of the slide: those the editor makes in the view with element.animate, on the bar or on what moves
 * with it. The caret's blink and the highlight of a change are CSS animations and do not count.
 */
export function slideAnimations(view: EditorView): Animation[] {
  return view.dom.getAnimations({ subtree: true }).filter((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition));
}

/** Where the text is: the top of the content, which a scroll and any move of the view's parts above it shift. */
export function textTop(view: EditorView): number {
  return view.contentDOM.getBoundingClientRect().top;
}

/** The part of the bar that shows: its box, clipped to the box of the view. 0 for a hidden bar. */
export function barShown(view: EditorView, bar: HTMLElement): number {
  if (bar.hidden) return 0;
  const b = bar.getBoundingClientRect();
  const r = view.dom.getBoundingClientRect();
  return Math.max(0, Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top));
}

/** Seek every animation of the slide to `t` ms and return the part of the bar that shows then. */
export function seekSlide(view: EditorView, bar: HTMLElement, list: Animation[], t: number): number {
  for (const a of list) a.currentTime = t;
  return barShown(view, bar);
}
