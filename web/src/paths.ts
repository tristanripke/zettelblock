// Path and link helpers. The path form follows the platform of the Shell:
// backslashes on Windows, forward slashes on macOS and Linux (19.9).

/**
 * The base URL of local files while the Shell sent no `host` message. A
 * Tauri shell sends its own base in `host` (18.3.6, 19.1).
 */
let fileUrlBase = 'https://file.zettelblock.local/';

/** The path form. Without a `host` message, Windows is the default. */
export type PathStyle = 'windows' | 'posix';
let pathStyle: PathStyle = 'windows';

/** Set the base URL of local files from the `host` message of the Shell. */
export function setFileUrlBase(base: unknown) {
  if (typeof base === 'string' && /^[a-z][a-z0-9+.-]*:\/\/[^/]+\/$/i.test(base)) fileUrlBase = base;
}

/** Set the path form from `host.platform`: `macos` and `linux` use the POSIX form. */
export function setPathStyle(platform: unknown) {
  if (platform === 'windows') pathStyle = 'windows';
  else if (platform === 'macos' || platform === 'linux') pathStyle = 'posix';
}

export function getPathStyle(): PathStyle {
  return pathStyle;
}

export function isExternalUrl(url: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(url) && !/^[a-z]:[\\/]/i.test(url);
}

function safeDecode(s: string): string {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
}

/** Remove angle brackets and a title from a markdown link destination. */
export function cleanDestination(raw: string): string {
  let url = raw.trim();
  if (url.startsWith('<')) {
    const close = url.indexOf('>');
    url = close > 0 ? url.slice(1, close) : url.slice(1);
  } else {
    const space = url.search(/\s/);
    if (space > 0) url = url.slice(0, space);
  }
  return url;
}

/**
 * Join `rel` to the folder `dir` and resolve `.` and `..` parts.
 * Windows form: the result uses backslashes, and an absolute `rel` (drive or
 * UNC) stays absolute. POSIX form: the result uses forward slashes, an
 * absolute `rel` starts with `/`, and a backslash is part of a file name.
 */
export function resolvePath(dir: string | null, rel: string, style: PathStyle = pathStyle): string | null {
  return style === 'posix' ? resolvePosix(dir, rel) : resolveWindows(dir, rel);
}

function resolvePosix(dir: string | null, rel: string): string | null {
  let path = rel;
  if (!path.startsWith('/')) {
    if (!dir) return null;
    path = dir.replace(/\/+$/, '') + '/' + path;
  }
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      out.pop();
      continue;
    }
    out.push(part);
  }
  return '/' + out.join('/');
}

function resolveWindows(dir: string | null, rel: string): string | null {
  let path = rel.replace(/\//g, '\\');
  const absolute = /^[a-z]:\\/i.test(path) || path.startsWith('\\\\');
  if (!absolute) {
    if (!dir) return null;
    path = dir.replace(/\//g, '\\').replace(/\\+$/, '') + '\\' + path;
  }
  const unc = path.startsWith('\\\\');
  const parts = path.split('\\').filter((p, i) => p !== '' || i === 0);
  const out: string[] = [];
  for (const part of parts) {
    if (part === '.' || part === '') continue;
    if (part === '..') {
      if (out.length > 1) out.pop();
      continue;
    }
    out.push(part);
  }
  return (unc ? '\\\\' : '') + out.join('\\');
}

/**
 * Make an image URL from a markdown image destination.
 * External and data URLs stay as they are. A local path becomes the file URL
 * base + encodeURIComponent(absolute path in the form of the platform).
 */
export function imageUrl(dir: string | null, dest: string, style: PathStyle = pathStyle): string | null {
  const url = cleanDestination(dest);
  if (!url) return null;
  if (/^(https?|data|blob):/i.test(url)) return url;
  if (isExternalUrl(url) && !/^file:/i.test(url)) return url;
  const local = /^file:/i.test(url) ? fileUrlPath(url, style) : url;
  const abs = resolvePath(dir, safeDecode(local), style);
  return abs ? fileUrlBase + encodeURIComponent(abs) : null;
}

/**
 * The path of a `file:` URL. Windows: `file:///C:/a.png` gives `C:/a.png`.
 * POSIX: `file:///home/a.png` and `file://localhost/home/a.png` give
 * `/home/a.png`, so the root stays.
 */
function fileUrlPath(url: string, style: PathStyle): string {
  if (style === 'windows') return url.replace(/^file:\/*/i, '');
  return '/' + url.replace(/^file:(\/\/(localhost)?)?\/*/i, '');
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;

export function isImagePath(path: string): boolean {
  return IMAGE_EXT.test(path.split(/[?#]/)[0]);
}

export type LinkKind = 'wiki' | 'file' | 'url';

/** Classify a markdown link destination. */
export function classifyLink(dest: string): { kind: LinkKind | 'anchor'; target: string } {
  const url = cleanDestination(dest);
  if (url.startsWith('#')) return { kind: 'anchor', target: safeDecode(url.slice(1)) };
  if (isExternalUrl(url)) return { kind: 'url', target: url };
  return { kind: 'file', target: safeDecode(url) };
}
