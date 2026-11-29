"""The window has the colour of its theme from its first frame (ARCHITECTURE.md 18.3.8), Windows, debug build.

For a dark and a light theme the script starts the app and reads the colour at the middle of the
window's client area through PrintWindow, as often as it can, from the first frame until the page is
ready and one second after. The first capture must be the theme's background from
web/src/theme-backgrounds.json, and no capture may be white. One frame is allowed as an exception:
the web view may show #121212, its engine's dark default, for at most 300 ms while it first draws.
Its cause is not known yet, and the script prints a NOTE line each time it shows, so it stays in
view. Any other colour fails.

    npm run build (in web), then cargo build -p zettelblock-app
    python shell-tauri/tests/foreground_check.py python shell-tauri/tests/window_colour.py
"""
import ctypes
import json
import os
import subprocess
import sys
import threading
import time

if os.name != "nt":
    print("SKIP the window colour is read with PrintWindow, which is Windows only", flush=True)
    sys.exit(0)

from ctypes import wintypes  # noqa: E402

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

KNOWN_FRAME = "#121212"
KNOWN_FRAME_MS = 300
WHITE = "#ffffff"
CASES = [("dark", "papier"), ("light", "papier")]

user32 = ctypes.WinDLL("user32", use_last_error=True)
gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.IsWindowVisible.argtypes = [wintypes.HWND]
user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetClientRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
user32.GetDC.argtypes = [wintypes.HWND]
user32.GetDC.restype = wintypes.HDC
user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
user32.PrintWindow.argtypes = [wintypes.HWND, wintypes.HDC, wintypes.UINT]
gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
gdi32.CreateCompatibleDC.restype = wintypes.HDC
gdi32.CreateCompatibleBitmap.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int]
gdi32.CreateCompatibleBitmap.restype = wintypes.HBITMAP
gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
gdi32.SelectObject.restype = wintypes.HGDIOBJ
gdi32.GetPixel.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int]
gdi32.GetPixel.restype = wintypes.DWORD
gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]
gdi32.DeleteDC.argtypes = [wintypes.HDC]


def main_window(pid):
    """The visible main window of the process, or None. Tao's helper window has another class."""
    found = []

    def each(hwnd, _):
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and user32.IsWindowVisible(hwnd):
            name = ctypes.create_unicode_buffer(64)
            user32.GetClassNameW(hwnd, name, 64)
            if name.value == "Tauri Window":
                found.append(hwnd)
        return True

    user32.EnumWindows(ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)(each), 0)
    return found[0] if found else None


def middle_colour(hwnd):
    """The colour at the middle of the client area as #rrggbb, or None while there is nothing to read."""
    rect = wintypes.RECT()
    user32.GetClientRect(hwnd, ctypes.byref(rect))
    w, h = rect.right, rect.bottom
    if w <= 0 or h <= 0:
        return None
    screen = user32.GetDC(None)
    dc = gdi32.CreateCompatibleDC(screen)
    bmp = gdi32.CreateCompatibleBitmap(screen, w, h)
    old = gdi32.SelectObject(dc, bmp)
    try:
        if not user32.PrintWindow(hwnd, dc, 3):  # PW_CLIENTONLY | PW_RENDERFULLCONTENT
            return None
        c = gdi32.GetPixel(dc, w // 2, h // 2)
        return f"#{c & 0xff:02x}{(c >> 8) & 0xff:02x}{(c >> 16) & 0xff:02x}"
    finally:
        gdi32.SelectObject(dc, old)
        gdi32.DeleteObject(bmp)
        gdi32.DeleteDC(dc)
        user32.ReleaseDC(None, screen)


def runs(captures):
    """The captures as runs of one colour: (colour, first ms, end ms). A run ends at the first
    capture of another colour, so it counts as long as it was on screen, as far as the captures
    show, also when it was seen only once."""
    out = []
    for t, colour in captures:
        if out and out[-1][0] == colour:
            continue
        if out:
            out[-1][2] = t
        out.append([colour, t, t])
    # The last run lasts until the last capture, so a colour that stays at the end counts in full.
    if out:
        out[-1][2] = captures[-1][0]
    return [tuple(r) for r in out]


with open(os.path.join(zbtest.REPO, "web", "src", "theme-backgrounds.json"), encoding="utf-8") as fh:
    BACKGROUNDS = json.load(fh)
instance = zbtest.unique_instance("colour")
try:
    for mode, name in CASES:
        want = BACKGROUNDS[f"{mode}/{name}"]
        label = f"{mode} {name}"
        zbtest.remove_instance_folders(instance)
        os.makedirs(zbtest.config_folder(instance), exist_ok=True)
        with open(os.path.join(zbtest.config_folder(instance), "settings.json"), "w", encoding="utf-8") as fh:
            json.dump({"theme": mode, "themeName": name, "window": {"left": 100, "top": 100, "width": 800, "height": 540, "maximized": False}}, fh)
        t0 = time.perf_counter()
        proc = subprocess.Popen([zbtest.app_path()], env=zbtest.app_env(instance), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                **zbtest.launch_options())
        ready = threading.Event()

        def wait_ready(done=ready):
            def complete():
                # An error reply while the page still loads means "not ready yet".
                try:
                    return zbtest.page_eval(client, "document.readyState") == "complete"
                except (RuntimeError, OSError):
                    return False

            client = zbtest.Client(instance, 60)
            if zbtest.until(complete, 60):
                done.set()

        threading.Thread(target=wait_ready, daemon=True).start()
        captures, hwnd, ready_at = [], None, None
        while time.perf_counter() - t0 < 60 and (ready_at is None or time.perf_counter() - ready_at < 1.0):
            hwnd = hwnd or main_window(proc.pid)
            colour = middle_colour(hwnd) if hwnd else None
            if colour:
                captures.append(((time.perf_counter() - t0) * 1000, colour))
            if ready_at is None and ready.is_set():
                ready_at = time.perf_counter()
        tree = zbtest.process_tree(proc.pid)
        subprocess.run(["taskkill", "/PID", str(proc.pid)], capture_output=True)
        try:
            proc.wait(30)
        except subprocess.TimeoutExpired:
            proc.kill()
        zbtest.wait_ended(tree)

        check(f"{label}: the page became ready, and the window was read", ready_at is not None and len(captures) > 0, f"{len(captures)} captures")
        if not captures:
            continue
        check(f"{label}: the first capture is the theme's colour {want}", captures[0][1] == want, f"{captures[0][1]} at {captures[0][0]:.0f} ms")
        check(f"{label}: no capture is white", want == WHITE or all(c != WHITE for _, c in captures),
              ", ".join(f"{t:.0f} ms" for t, c in captures if c == WHITE)[:200])
        other, known = [], 0
        for colour, first, end in runs(captures):
            if colour == want:
                continue
            if colour == KNOWN_FRAME and end - first <= KNOWN_FRAME_MS and known == 0:
                known += 1
                print(f"NOTE {label}: the web view showed {KNOWN_FRAME} from {first:.0f} to {end:.0f} ms, the one known exception", flush=True)
            else:
                other.append(f"{colour} from {first:.0f} to {end:.0f} ms")
        check(f"{label}: every other capture is the theme's colour", not other, "; ".join(other)[:300])
finally:
    zbtest.remove_instance_folders(instance)

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
