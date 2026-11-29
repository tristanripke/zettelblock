// KaTeX rendering with a small cache.
import katex from 'katex';

const cache = new Map<string, string>();

export function renderMath(src: string, display: boolean): string {
  const key = (display ? 'D' : 'I') + src;
  let html = cache.get(key);
  if (html === undefined) {
    try {
      html = katex.renderToString(src, {
        displayMode: display,
        throwOnError: false,
        strict: 'ignore',
        output: 'htmlAndMathml',
      });
    } catch (e) {
      const div = document.createElement('span');
      div.className = 'cm-math-error';
      div.textContent = String((e as Error).message ?? e);
      html = div.outerHTML;
    }
    if (cache.size > 500) cache.clear();
    cache.set(key, html);
  }
  return html;
}

export function mathElement(src: string, display: boolean, cls: string): HTMLElement {
  const el = document.createElement(display ? 'div' : 'span');
  el.className = cls;
  el.innerHTML = renderMath(src, display);
  return el;
}
