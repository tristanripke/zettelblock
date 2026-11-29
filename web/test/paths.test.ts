import { afterEach, describe, expect, it } from 'vitest';
import { getPathStyle, imageUrl, resolvePath, setFileUrlBase, setPathStyle } from '../src/paths';

afterEach(() => {
  setPathStyle('windows');
  setFileUrlBase('https://file.zettelblock.local/');
});

describe('resolvePath, Windows form', () => {
  it('joins and resolves dot parts with backslashes', () => {
    expect(resolvePath('C:\\notes', 'img/a.png', 'windows')).toBe('C:\\notes\\img\\a.png');
    expect(resolvePath('C:\\notes\\sub', '../a.png', 'windows')).toBe('C:\\notes\\a.png');
    expect(resolvePath('C:\\notes', './a.png', 'windows')).toBe('C:\\notes\\a.png');
  });

  it('keeps an absolute path and a UNC path', () => {
    expect(resolvePath('C:\\notes', 'D:/pics/a.png', 'windows')).toBe('D:\\pics\\a.png');
    expect(resolvePath(null, '\\\\server\\share\\a.png', 'windows')).toBe('\\\\server\\share\\a.png');
  });

  it('gives null for a relative path without a folder', () => {
    expect(resolvePath(null, 'a.png', 'windows')).toBeNull();
  });
});

describe('resolvePath, POSIX form (macOS and Linux, 19.9)', () => {
  it('joins and resolves dot parts with forward slashes', () => {
    expect(resolvePath('/home/ana/notes', 'img/a.png', 'posix')).toBe('/home/ana/notes/img/a.png');
    expect(resolvePath('/home/ana/notes/', '../a.png', 'posix')).toBe('/home/ana/a.png');
    expect(resolvePath('/Users/ana/notes', './a.png', 'posix')).toBe('/Users/ana/notes/a.png');
  });

  it('keeps an absolute path and stops at the root', () => {
    expect(resolvePath('/home/ana', '/tmp/a.png', 'posix')).toBe('/tmp/a.png');
    expect(resolvePath('/home', '../../../a.png', 'posix')).toBe('/a.png');
  });

  it('keeps a backslash as a part of the file name', () => {
    expect(resolvePath('/home/ana', 'a\\b.png', 'posix')).toBe('/home/ana/a\\b.png');
  });

  it('gives null for a relative path without a folder', () => {
    expect(resolvePath(null, 'a.png', 'posix')).toBeNull();
  });
});

describe('setPathStyle and imageUrl', () => {
  it('follows host.platform and keeps Windows for unknown values', () => {
    expect(getPathStyle()).toBe('windows');
    setPathStyle('linux');
    expect(getPathStyle()).toBe('posix');
    setPathStyle('darwin');
    expect(getPathStyle()).toBe('posix');
    setPathStyle('macos');
    expect(getPathStyle()).toBe('posix');
    setPathStyle('windows');
    expect(getPathStyle()).toBe('windows');
  });

  it('builds a POSIX image URL with the file URL base of the host', () => {
    setFileUrlBase('zettelblockfile://localhost/');
    setPathStyle('linux');
    expect(imageUrl('/home/ana/notes', 'img/a%20b.png')).toBe('zettelblockfile://localhost/' + encodeURIComponent('/home/ana/notes/img/a b.png'));
    expect(imageUrl('/home/ana/notes', '<pics/%C3%A4.png>')).toBe('zettelblockfile://localhost/' + encodeURIComponent('/home/ana/notes/pics/ä.png'));
  });

  it('keeps the root of a POSIX file: URL', () => {
    setFileUrlBase('zettelblockfile://localhost/');
    expect(imageUrl('/x', 'file:///Users/ana/a.png', 'posix')).toBe('zettelblockfile://localhost/' + encodeURIComponent('/Users/ana/a.png'));
    expect(imageUrl('/x', 'file://localhost/Users/ana/a.png', 'posix')).toBe('zettelblockfile://localhost/' + encodeURIComponent('/Users/ana/a.png'));
    expect(imageUrl('/x', 'file:/Users/ana/a.png', 'posix')).toBe('zettelblockfile://localhost/' + encodeURIComponent('/Users/ana/a.png'));
  });

  it('builds a Windows image URL with the default file URL base', () => {
    expect(imageUrl('C:\\notes', 'img/a.png')).toBe('https://file.zettelblock.local/' + encodeURIComponent('C:\\notes\\img\\a.png'));
    expect(imageUrl('C:\\notes', 'file:///D:/pics/a.png')).toBe('https://file.zettelblock.local/' + encodeURIComponent('D:\\pics\\a.png'));
  });

  it('leaves web and data URLs alone', () => {
    setPathStyle('macos');
    expect(imageUrl('/x', 'https://example.com/a.png')).toBe('https://example.com/a.png');
    expect(imageUrl('/x', 'data:image/png;base64,AA==')).toBe('data:image/png;base64,AA==');
  });
});
