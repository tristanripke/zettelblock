"""The window keeps its position, size, and maximized state (ARCHITECTURE.md 18.3.8).
Windows only: it moves the real window with SetWindowPos.

1. Move and size the window, close the app: settings.json has the bounds, and a restart
   puts the window there again.
2. Maximize, close: a restart is maximized.
3. A position on a monitor that does not exist: the window opens on the screen.

Usage: python placement.py --app <program>   (a test instance of its own)
"""
import argparse, ctypes, json, os, sys, time
from contextlib import contextmanager
from ctypes import wintypes

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

INSTANCE = zbtest.unique_instance("placement")
user32 = ctypes.WinDLL("user32", use_last_error=True)


def main_window(pid):
    found = []
    proc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def each(hwnd, _):
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and user32.IsWindowVisible(hwnd) and user32.GetWindow(hwnd, 4) == 0:
            buf = ctypes.create_unicode_buffer(256)
            user32.GetWindowTextW(hwnd, buf, 256)
            if buf.value.startswith("Zettelblock"):
                found.append(hwnd)
        return True

    user32.EnumWindows(proc(each), 0)
    return found[0] if found else None


def rect(hwnd):
    r = wintypes.RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(r))
    return r.left, r.top, r.right - r.left, r.bottom - r.top


@contextmanager
def started(app, first):
    """The app with the file, and its main window once it shows. Each start keeps the folders of the
    instance, because the next start must find the window in its settings."""
    with zbtest.app(INSTANCE, first, program=app, timeout=60, keep_settings=True) as (proc, c):
        pid = c.call("ping")["pid"]
        hwnd = None
        deadline = time.time() + 20
        while hwnd is None and time.time() < deadline:
            hwnd = main_window(pid)
            time.sleep(0.2)
        time.sleep(1.0)
        yield c, hwnd


def settings_file():
    return os.path.join(zbtest.config_folder(INSTANCE), "settings.json")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--app", required=True)
    args = ap.parse_args()
    work = zbtest.work_folder("place")
    first = os.path.join(work, "a.md")
    with open(first, "w", encoding="utf-8") as fh:
        fh.write("# Placement\n")
    dpi = ctypes.windll.user32.GetDpiForSystem() / 96.0

    try:
        # 1. Move and size, close, restart.
        with started(args.app, first) as (c, hwnd):
            check("the window opens", hwnd is not None)
            user32.SetWindowPos(hwnd, 0, 140, 120, 900, 640, 0x0004 | 0x0010)  # SWP_NOZORDER | SWP_NOACTIVATE
            time.sleep(1.5)
        saved = json.load(open(settings_file(), encoding="utf-8")).get("window") or {}
        # The app saves the inner size (the outer size less the invisible resize borders), and
        # restores it as the inner size, so the round trip below is exact.
        check("settings.json has the bounds", abs(saved.get("left", -1) - 140 / dpi) < 2 and 0 <= 900 / dpi - saved.get("width", 0) < 30 and saved.get("maximized") is False,
              json.dumps(saved))
        with started(args.app, first) as (c, hwnd):
            x, y, w, h = rect(hwnd)
            check("a restart puts the window there again", abs(x - 140) <= 2 and abs(y - 120) <= 2 and abs(w - 900) <= 2 and abs(h - 640) <= 2, f"{x},{y} {w}x{h}")

            # 2. Maximize, close, restart.
            c.call("window", {"action": "maximize"})
            time.sleep(1.0)
        saved = json.load(open(settings_file(), encoding="utf-8")).get("window") or {}
        check("settings.json has maximized and keeps the normal bounds", saved.get("maximized") is True and 0 <= 900 / dpi - saved.get("width", 0) < 30, json.dumps(saved))
        with started(args.app, first) as (c, hwnd):
            check("a restart is maximized", bool(user32.IsZoomed(hwnd)))
            c.call("window", {"action": "restore"})
            time.sleep(1.0)
            x, y, w, h = rect(hwnd)
            check("restore gives the normal bounds again", abs(x - 140) <= 2 and abs(w - 900) <= 2, f"{x},{y} {w}x{h}")

        # 3. A monitor that does not exist any more.
        data = json.load(open(settings_file(), encoding="utf-8"))
        data["window"] = {"left": -30000, "top": -30000, "width": 900, "height": 640, "maximized": False}
        json.dump(data, open(settings_file(), "w", encoding="utf-8"))
        with started(args.app, first) as (c, hwnd):
            x, y, w, h = rect(hwnd)
            sw, sh = user32.GetSystemMetrics(0), user32.GetSystemMetrics(1)
            check("a position on a lost monitor opens on the screen", 0 <= x < sw and 0 <= y < sh, f"{x},{y} on {sw}x{sh}")
    finally:
        # Each start keeps the folders for the next one. They go here, also when the script stops early.
        zbtest.remove_instance_folders(INSTANCE)
    print("FAILS:", fails)
    sys.exit(zbtest.exit_code())


if __name__ == "__main__":
    main()
