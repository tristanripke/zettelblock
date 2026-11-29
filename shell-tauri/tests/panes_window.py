"""Live check of panes in the real window on Windows, debug build.

The title row with several tab bars, the drag areas, the snap layouts of the
maximize button, a saved layout over a restart, and file drags from the Shell
through the page and back. It sends no key or mouse input: Windows answers
ChildWindowFromPointEx and WM_NCHITTEST, messages go only to the app's own windows, and
a double click is a DOM event. The maximize by double click runs only with ZB_TEST_FOCUS=1,
because an app started without the focus changes no window state. A person must still
check a real window drag, the snap layouts flyout, and a real file drag from Explorer.

    npm run build (in web), then cargo build -p zettelblock-app -p zblock
    python shell-tauri/tests/panes_window.py
"""
import ctypes
import ctypes.wintypes as wt
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

user32 = ctypes.WinDLL("user32", use_last_error=True)
# Physical pixels: the same numbers as the Shell and the overlay.
user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
user32.ChildWindowFromPointEx.argtypes = [wt.HWND, wt.POINT, wt.UINT]
user32.ChildWindowFromPointEx.restype = wt.HWND
user32.SendMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
user32.SendMessageW.restype = ctypes.c_ssize_t
user32.PostMessageW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM]
user32.SetWindowPos.argtypes = [wt.HWND, wt.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wt.UINT]
user32.ClientToScreen.argtypes = [wt.HWND, ctypes.POINTER(wt.POINT)]
user32.GetAncestor.argtypes = [wt.HWND, wt.UINT]
user32.GetAncestor.restype = wt.HWND
user32.IsZoomed.argtypes = [wt.HWND]
WM_NCHITTEST, HTMAXBUTTON, WM_NCMOUSEMOVE, WM_NCMOUSELEAVE = 0x84, 9, 0xA0, 0x2A2
SWP_NOZORDER, SWP_NOACTIVATE = 0x4, 0x10
GA_ROOT = 2

ZBLOCK = zbtest.zblock_path()
INSTANCE = zbtest.unique_instance("paneswin")
ENV = zbtest.app_env(INSTANCE)


def zb(*args):
    r = subprocess.run([ZBLOCK, *args], env=ENV, capture_output=True, text=True, encoding="utf-8", timeout=60)
    return r.returncode, r.stdout.strip(), r.stderr.strip()


work = zbtest.work_folder("paneswin")
names = {n: os.path.join(work, n + ".md") for n in "abcdefghij"}
for n, path in names.items():
    with open(path, "w", encoding="utf-8") as f:
        f.write(f"# {n}\n\nText of {n}.\n")


def started(c):
    """Waits until the app shows the first file, and a moment for the page to draw."""
    for _ in range(600):
        if zbtest.tab_of(c, names["a"]):
            break
        time.sleep(0.1)
    time.sleep(0.8)


def js(c, script):
    return zbtest.page_eval(c, script)


def rect(c, selector):
    return js(c, "(() => { const e = document.querySelector(%s); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()" % json.dumps(selector))


def overlay(c):
    return c.call("debug", {"action": "snapOverlay"})


def main_hwnd(c):
    return user32.GetAncestor(wt.HWND(overlay(c)["hwnd"]), GA_ROOT)


def to_screen(hwnd, x, y):
    p = wt.POINT(int(x), int(y))
    user32.ClientToScreen(hwnd, ctypes.byref(p))
    return p


def check_overlay(c, hwnd, label):
    """The child window lies on the HTML button, and Windows finds it there."""
    dpr = js(c, "window.devicePixelRatio")
    b, o = rect(c, ".zb-controls-windows .zb-control-maximize"), overlay(c)
    if not b or not o:
        check(f"{label}: the maximize button has its child window", False, f"{b} {o}")
        return
    near = abs(o["x"] - b["x"] * dpr) <= 1.5 and abs(o["y"] - b["y"] * dpr) <= 1.5 and abs(o["width"] - b["w"] * dpr) <= 1.5 and abs(o["height"] - b["h"] * dpr) <= 1.5
    check(f"{label}: the child window lies on the button", near, f"{o} / {b} x {dpr}")
    p = to_screen(hwnd, o["x"] + o["width"] / 2, o["y"] + o["height"] / 2)
    # In this window, whatever other windows lie on top of it. Outside the client area: none.
    found = user32.ChildWindowFromPointEx(hwnd, wt.POINT(int(o["x"] + o["width"] / 2), int(o["y"] + o["height"] / 2)), 0)
    check(f"{label}: Windows finds the child window at the button", int(found or 0) == o["hwnd"], f"{found} / {o['hwnd']}")
    answer = user32.SendMessageW(wt.HWND(o["hwnd"]), WM_NCHITTEST, 0, (p.y << 16) | (p.x & 0xffff))
    check(f"{label}: it answers HTMAXBUTTON, for the snap layouts", answer == HTMAXBUTTON, str(answer))


BARS = """(() => [...document.querySelectorAll('.zb-bar')].map((bar) => {
  const r = bar.getBoundingClientRect(), drag = bar.querySelector('.zb-drag'), d = drag && drag.getBoundingClientRect();
  const tabs = [...bar.querySelectorAll('.zb-tab')].map((t) => t.getBoundingClientRect());
  const hit = d && d.width > 0 ? document.elementFromPoint(d.x + d.width / 2, d.y + d.height / 2) : null;
  return { x: r.x, w: r.width, drag: drag ? drag.dataset.drag : null, dragWidth: d ? d.width : 0, dragHit: !!hit && hit === drag,
           controls: !!bar.querySelector('.zb-controls'), tabs: tabs.length, tabWidth: tabs.length ? Math.round(tabs[0].width) : 0,
           tabsEnd: tabs.length ? Math.max(...tabs.map((t) => t.right)) : r.x, controlsStart: document.querySelector('.zb-cog').getBoundingClientRect().left };
}))()"""
LOWER = """(() => [...document.querySelectorAll('.zb-pane-bar')].filter((b) => !b.hidden && b.getBoundingClientRect().height > 0).map((b) => ({
  drag: b.querySelectorAll('.zb-drag').length, controls: b.querySelectorAll('.zb-controls').length, tabs: b.querySelectorAll('.zb-tab').length })))()"""
PANE_OF = """(tab) => { const t = document.querySelector('[data-tab="' + tab + '"]'); const b = t && t.closest('[data-pane]'); return b ? b.dataset.pane : null; }"""
BODY = "(() => { const e = document.querySelector('.zb-pane[data-pane=\"%s\"] .zb-pane-body'); const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()"
ZONE = "(() => { const e = document.querySelector('.zb-drop-zone'); const on = !!e && e.classList.contains('is-on'); const r = e ? e.getBoundingClientRect() : {}; return { on, x: r.x, y: r.y, w: r.width, h: r.height }; })()"


def size(hwnd, dpr, width, height):
    """The window size in CSS pixels."""
    user32.SetWindowPos(hwnd, None, 40, 40, int(width * dpr), int(height * dpr), SWP_NOZORDER | SWP_NOACTIVATE)


def check_buttons_inside(c, label):
    """All window buttons and the cog lie inside the window."""
    r = js(c, """(() => { const w = document.documentElement.clientWidth; const e = [...document.querySelectorAll('.zb-controls .zb-control, .zb-cog')].map((b) => b.getBoundingClientRect().right); return { w, right: Math.round(Math.max(...e)) }; })()""")
    check(f"{label}: the window buttons lie inside the window", r["right"] <= r["w"] + 1, str(r))


def tab_id(path):
    return next(t["tabId"] for t in json.loads(zb("tabs", "--json")[1])["tabs"] if t["path"] == path)


def pane_body(c, path):
    pane = js(c, "(%s)(%s)" % (PANE_OF, json.dumps(tab_id(path))))
    return pane, js(c, BODY % pane)


try:
    # The first start keeps its folders: the restart must find the panes and their sizes in its settings.
    with zbtest.app(INSTANCE, names["a"], timeout=90, keep_settings=True) as (proc, c):
        started(c)
        zb("open", names["b"], "--right", names["a"])
        zb("open", names["c"], "--right", names["b"])
        zb("open", names["d"], "--below", names["a"])
        time.sleep(0.5)
        hwnd = main_hwnd(c)
        dpr = js(c, "window.devicePixelRatio")
        size(hwnd, dpr, 1500, 800)
        time.sleep(0.6)
        check_buttons_inside(c, "three bars at 1500 px")

        bars = js(c, BARS)
        check("the title row has one bar for each top pane", len(bars) == 3, str([round(b["w"]) for b in bars]))
        check("each top bar has a drag area that gets the pointer", all(b["drag"] == "true" and b["dragWidth"] > 0 and b["dragHit"] for b in bars), str([(round(b["dragWidth"]), b["dragHit"]) for b in bars]))
        check("the window buttons stay outside the bars, so no pane can push them", [b["controls"] for b in bars] == [False, False, False], str([b["controls"] for b in bars]))
        lower = js(c, LOWER)
        check("a lower pane has a bar with no drag area and no window buttons", len(lower) == 1 and lower[0]["drag"] == 0 and lower[0]["controls"] == 0 and lower[0]["tabs"] == 1, str(lower))
        check_overlay(c, hwnd, "three bars")
        first = bars[0]
        at_drag = user32.ChildWindowFromPointEx(hwnd, wt.POINT(int((first["x"] + first["w"] - 10) * dpr), int(15 * dpr)), 0)
        check("the child window does not take a drag area", int(at_drag or 0) != overlay(c)["hwnd"] and int(at_drag or 0) != 0, str(at_drag))

        # The window edge: the buttons stay at the right when the panes change.
        before = overlay(c)
        code, _, err = zb("close", names["c"])
        time.sleep(0.5)
        after = overlay(c)
        check("closing a top pane leaves the buttons in place", code == 0 and abs(before["x"] - after["x"]) <= 1 and abs(before["width"] - after["width"]) <= 1, f"{before} / {after}")
        check_overlay(c, hwnd, "two bars")
        zb("open", names["c"], "--right", names["b"])
        time.sleep(0.5)

        # The hover of the maximize button, from the child window of the Shell.
        # The real mouse is elsewhere, so Windows sends the leave at once: read what the Shell sent.
        o = overlay(c)
        user32.PostMessageW(wt.HWND(o["hwnd"]), WM_NCMOUSEMOVE, HTMAXBUTTON, 0)
        time.sleep(0.2)
        user32.PostMessageW(wt.HWND(o["hwnd"]), WM_NCMOUSELEAVE, 0, 0)
        time.sleep(0.4)
        hovers = [m.get("hover") for m in c.call("debug", {"action": "posted", "type": "captionHover"})["messages"]]
        check("the child window tells the page the hover", True in hovers and hovers[-1] is False, str(hovers))

        # A double click on the drag area of any top bar maximizes. A DOM event, no input. An app started
        # without the focus changes no window state, so this needs a run with the focus (ZB_TEST_FOCUS=1).
        with_focus = os.environ.get("ZB_TEST_FOCUS") == "1"
        if not with_focus:
            print("NOTE the double click to maximize and restore runs only with ZB_TEST_FOCUS=1: "
                  "an app started without the focus changes no window state", flush=True)
        for i, name in ((0, "first"), (1, "middle")) if with_focus else ():
            js(c, "document.querySelectorAll('.zb-bar')[%d].querySelector('.zb-drag').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); 0" % i)
            time.sleep(0.7)
            zoomed = bool(user32.IsZoomed(hwnd))
            check(f"a double click on the {name} bar maximizes", zoomed)
            check_overlay(c, hwnd, f"maximized from the {name} bar")
            js(c, "document.querySelectorAll('.zb-bar')[%d].querySelector('.zb-drag').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); 0" % i)
            time.sleep(0.7)
            check(f"a second double click on the {name} bar restores", not user32.IsZoomed(hwnd))

        # Width: room for tabs beside the window buttons, and the narrow window.
        for width in (1500, 1100, 900, 800):
            size(hwnd, dpr, width, 700)
            time.sleep(0.6)
            bars = js(c, BARS)
            collapsed = json.loads(zb("tabs", "--json")[1])["collapsed"]
            room = [(round(b["w"]), b["tabWidth"], round(b["dragWidth"])) for b in bars]
            check_buttons_inside(c, f"{width} px, bars (width, tab, drag) {room}, collapsed {collapsed}")
            check(f"{width} px: no bar runs under the cog", all(b["x"] + b["w"] <= b["controlsStart"] + 1 for b in bars), str([(round(b["x"] + b["w"]), round(b["controlsStart"])) for b in bars]))
            check_overlay(c, hwnd, f"{width} px")
        size(hwnd, dpr, 700, 600)
        time.sleep(0.8)
        listing = json.loads(zb("tabs", "--json")[1])
        bars = js(c, BARS)
        check("under 720 px: the page reports collapsed", listing["collapsed"] is True, f"{len(bars)} bars")
        check("under 720 px: one bar with a drag area", len(bars) == 1 and bars[0]["dragWidth"] > 0, str(bars)[:120])
        check("under 720 px: the tree keeps all panes", len(listing["panes"]) == 4)
        check_overlay(c, hwnd, "under 720 px")
        check_buttons_inside(c, "under 720 px")
        size(hwnd, dpr, 1500, 800)
        time.sleep(0.8)
        check("wider again: the bars return", len(js(c, BARS)) == 3 and json.loads(zb("tabs", "--json")[1])["collapsed"] is False)

        # File drags: the real page and the real Shell, with no system drag.
        pane_b, body = pane_body(c, names["b"])
        x, y = body["x"] + body["w"] / 2, body["y"] + body["h"] / 2
        c.call("debug", {"action": "fileDrag", "phase": "over", "x": x, "y": y})
        time.sleep(0.25)
        zone = js(c, ZONE)
        check("a file over the middle of a pane lights the whole pane", zone["on"] and abs(zone["w"] - body["w"]) < 2, str(zone))
        c.call("debug", {"action": "fileDrag", "phase": "over", "x": body["x"] + 8, "y": y})
        time.sleep(0.25)
        check("a pane too narrow to split shows no edge zone (half would be under 170 px)", body["w"] / 2 >= 170 or js(c, ZONE)["on"] is False, str(body["w"]))
        _, wide = pane_body(c, names["a"])
        c.call("debug", {"action": "fileDrag", "phase": "over", "x": wide["x"] + 8, "y": wide["y"] + wide["h"] / 2})
        time.sleep(0.25)
        check("at 3 across, a left edge offers no new pane", js(c, ZONE)["on"] is False)
        c.call("debug", {"action": "fileDrag", "phase": "over", "x": wide["x"] + wide["w"] / 2, "y": wide["y"] + 6})
        time.sleep(0.25)
        zone = js(c, ZONE)
        check("a file at the top edge lights the top half", zone["on"] and abs(zone["h"] - wide["h"] / 2) < 3 and abs(zone["w"] - wide["w"]) < 3, str(zone))
        c.call("debug", {"action": "fileDrag", "phase": "leave"})
        time.sleep(0.25)
        check("leaving ends the light", js(c, ZONE)["on"] is False)

        c.call("debug", {"action": "fileDrag", "phase": "over", "x": x, "y": y})
        c.call("debug", {"action": "fileDrop", "paths": [names["e"], names["f"]], "x": x, "y": y})
        time.sleep(0.9)
        r = json.loads(zb("tabs", "--json")[1])
        pane = next(p for p in r["panes"] if tab_id(names["b"]) in p["tabIds"])
        check("a drop in the middle joins that pane, and the first file shows", tab_id(names["e"]) in pane["tabIds"] and tab_id(names["f"]) in pane["tabIds"] and pane["showingTabId"] == tab_id(names["e"]) and pane["active"], str(pane))

        _, body = pane_body(c, names["d"])
        x, y = body["x"] + body["w"] / 2, body["y"] + body["h"] - 6
        c.call("debug", {"action": "fileDrag", "phase": "over", "x": x, "y": y})
        time.sleep(0.2)
        c.call("debug", {"action": "fileDrop", "paths": [names["g"]], "x": x, "y": y})
        time.sleep(0.9)
        r = json.loads(zb("tabs", "--json")[1])
        pane = next(p for p in r["panes"] if tab_id(names["g"]) in p["tabIds"])
        check("a drop at the bottom edge makes a pane below", "bottom" in pane["position"] and pane["tabIds"] == [tab_id(names["g"])], pane["position"])

        _, body = pane_body(c, names["c"])
        x, y = body["x"] + body["w"] - 6, body["y"] + body["h"] / 2
        c.call("debug", {"action": "fileDrag", "phase": "over", "x": x, "y": y})
        time.sleep(0.2)
        zone = js(c, ZONE)
        full = abs(zone["w"] - body["w"]) < 3 if zone["on"] else True
        check("at 3 across, the right edge offers no new pane", full, str(zone))
        c.call("debug", {"action": "fileDrop", "paths": [names["h"]], "x": x, "y": y})
        time.sleep(0.9)
        r = json.loads(zb("tabs", "--json")[1])
        check("at 3 across, a drop at the edge still opens the file, with no fourth column", any(t["path"] == names["h"] for t in r["tabs"]) and {p["position"].split(",")[0] for p in r["panes"]} == {"left", "middle", "right"}, str([p["position"] for p in r["panes"]]))

        # Sizes over a restart.
        tree = c.call("debug", {"action": "posted", "type": "tabState"})["messages"][-1]["layout"]
        r = zbtest.page_eval(c, "window.__p = undefined; window.zettelblock.shellCall('paneSizes', { splitId: %s, sizes: [2, 1, 1] }).then((x) => window.__p = x); 0" % json.dumps(tree["id"]))
        time.sleep(1.8)
        saved_positions = sorted(p["position"] for p in json.loads(zb("tabs", "--json")[1])["panes"])
        saved_ratio = js(c, BARS)[0]["w"] / js(c, BARS)[1]["w"]

    time.sleep(0.5)
    with zbtest.app(INSTANCE, names["a"], timeout=90) as (proc, c):
        started(c)
        time.sleep(0.8)
        r = json.loads(zb("tabs", "--json")[1])
        check("after a restart: the same panes", sorted(p["position"] for p in r["panes"]) == saved_positions, str(saved_positions))
        bars = js(c, BARS)
        check("after a restart: the page draws three bars", len(bars) == 3, str(len(bars)))
        ratio = bars[0]["w"] / bars[1]["w"]
        check("after a restart: the sizes stay", abs(ratio - saved_ratio) < 0.25, f"{ratio:.2f} / {saved_ratio:.2f}")
        check_overlay(c, main_hwnd(c), "after a restart")
        check_buttons_inside(c, "after a restart")
        shown = js(c, "[...document.querySelectorAll('.zb-pane')].filter((p) => p.querySelector('.cm-content') && p.querySelector('.cm-content').offsetHeight > 0).length")
        check("after a restart: each pane draws its document", shown == len(r["panes"]), f"{shown} of {len(r['panes'])}")
finally:
    # The folders of the first start stay for the restart. Should the script stop in between, they go here.
    zbtest.remove_instance_folders(INSTANCE)

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
