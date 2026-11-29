// Link addresses that are safe to put into HTML or markdown (Copy as rich text, the paste of formatted
// text). The check normalizes like the URL parser of the browser before it decides, so a scheme with a
// tab or a control character in it (java<tab>script:) cannot slip through as a "relative" address.

/** C0 control characters and the space, as the URL standard strips them at both ends. */
const EDGE = /^[\u0000- ]+|[\u0000- ]+$/g;
/** Tab, line feed and carriage return: the URL parser removes them anywhere. */
const TAB_NEWLINE = /[\t\n\r]/g;
/** Any other control character: a reason to refuse the address. */
const CONTROL = /[\u0000-\u001f\u007f]/;
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;

/** The address without angle brackets, tabs and line breaks, and without controls and spaces at the ends. */
function normalize(url: string): string {
  return url.replace(/^<([^]*)>$/, '$1').replace(TAB_NEWLINE, '').replace(EDGE, '');
}

/**
 * The address if it is http, https, mailto, or relative (no ":" before the first "/", "?" or "#"),
 * else null. An address with a control character is refused.
 */
export function safeHref(url: string): string | null {
  const u = normalize(url);
  if (CONTROL.test(u)) return null;
  const scheme = SCHEME.exec(u);
  if (scheme) return /^(?:https?|mailto)$/i.test(scheme[1]) ? u : null;
  const colon = u.indexOf(':');
  const first = u.search(/[/?#]/);
  if (colon >= 0 && (first < 0 || colon < first)) return null;
  return u;
}

/** The address if it is absolute http, https, or mailto (a pasted link), or else null. */
export function absoluteHref(url: string): string | null {
  const u = safeHref(url);
  return u !== null && SCHEME.test(u) ? u : null;
}
