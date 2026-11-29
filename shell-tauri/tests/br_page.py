"""Live check of <br> as a line break (ARCHITECTURE.md 5.1), debug build.

A file with <br> in a paragraph and in table cells opens in the real app. The page draws the breaks,
Shift+Enter in a cell editor adds one, and the file on disk keeps the source. With ZB_TEST_FOCUS=1 it also
sends a real Alt+Enter from the keyboard to the app window. When Windows does not let the script bring
that window to the front, the script asks for one click on it and waits 20 s. Without the click the
check is SKIPPED.

    npm run build (in web), then cargo build -p zettelblock-app
    python shell-tauri/tests/br_page.py
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails, until  # noqa: E402

INSTANCE = zbtest.unique_instance("brpage")


TEXT = "# Breaks\n\nfirst<br>second<br/>third\n\n| Name | Values |\n| --- | --- |\n| alpha | one<br>two<br />three |\n| beta | kept \\<br> as text |\n\nThe end.\n"
work = zbtest.work_folder("brpage")
path = os.path.join(work, "breaks.md")
with open(path, "w", encoding="utf-8", newline="\n") as f:
    f.write(TEXT)


def disk():
    with open(path, encoding="utf-8") as f:
        return f.read()


with zbtest.app(INSTANCE, path, timeout=90) as (proc, c):
    until(lambda: zbtest.tab_of(c, path), 60)
    time.sleep(1.0)
    tab = zbtest.tab_of(c, path)
    DOC = "const zb = window.zettelblock; const d = zb.docs.get(%s) ?? zb.active(); const v = d.view;" % json.dumps(tab)

    def page(script):
        return json.loads(zbtest.page_eval(c, "JSON.stringify((() => { %s %s })())" % (DOC, script)))

    page("v.dispatch({ selection: { anchor: v.state.doc.length } }); return 1;")
    time.sleep(0.4)
    r = page("""
      const line = [...v.contentDOM.querySelectorAll('.cm-line')].find((l) => l.textContent.startsWith('first'));
      const cells = [...v.dom.querySelectorAll('.cm-table-widget td')];
      const values = cells.find((c) => c.textContent.startsWith('one'));
      const kept = cells.find((c) => c.textContent.includes('kept'));
      return { line: line ? line.querySelectorAll('.cm-br').length : -1, cell: values ? values.querySelectorAll('br').length : -1, kept: kept ? kept.textContent : null };
    """)
    check("a paragraph breaks at each <br>", r["line"] == 2, str(r))
    check("a table cell breaks at each <br>", r["cell"] == 2, str(r))
    check("an escaped \\<br> stays text", r["kept"] == "kept <br> as text", str(r))

    # Shift+Enter in the cell editor, then a word: the file gets <br> in the same row.
    page("""
      const td = [...v.dom.querySelectorAll('.cm-table-widget td')].find((c) => c.textContent.startsWith('one'));
      const b = td.getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.bottom - 4, button: 0 };
      td.dispatchEvent(new MouseEvent('mousedown', at));
      td.dispatchEvent(new MouseEvent('mouseup', at));
      return 1;
    """)
    time.sleep(0.4)
    page("""
      const ed = v.dom.querySelector('.cm-table-widget .cm-editor .cm-content');
      ed.focus();
      ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', code: 'End', bubbles: true, cancelable: true }));
      ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', altKey: true, bubbles: true, cancelable: true }));
      document.execCommand('insertText', false, 'four');
      return 1;
    """)
    row = lambda: next((l for l in disk().split("\n") if l.startswith("| alpha")), "")  # noqa: E731
    check("Alt+Enter in a cell writes <br> into the same row of the file", until(lambda: row() == "| alpha | one<br>two<br />three<br>four |"), repr(row()))
    check("the file keeps its other lines", until(lambda: disk().count("\n") == TEXT.count("\n")), repr(disk()))

    # A real Alt+Enter from the keyboard (Windows): the cell gets <br>, and the system does nothing else with it
    # (no menu, no full screen, no other window state). It brings the app window to the front and sends real key
    # input to the computer, so it runs only in a run with the focus (ZB_TEST_FOCUS=1), while nobody types.
    if os.name == "nt" and os.environ.get("ZB_TEST_FOCUS") != "1":
        print("NOTE the real Alt+Enter is sent only with ZB_TEST_FOCUS=1, because it takes the foreground", flush=True)
    elif os.name == "nt":
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.windll.user32
        found = []

        @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        def each(hwnd, _):
            pid = wintypes.DWORD()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if pid.value == proc.pid and user32.IsWindowVisible(hwnd):
                found.append(hwnd)
            return True

        user32.EnumWindows(each, 0)
        state = lambda: page("return { fs: !!document.fullscreenElement, w: window.outerWidth, h: window.outerHeight };")  # noqa: E731

        def in_front():
            return bool(found) and user32.GetForegroundWindow() == found[0]

        # Windows may refuse to bring the window of a background program to the front. Then a
        # click of the person at the computer brings it there.
        if found and not (user32.SetForegroundWindow(found[0]) and in_front()):
            print("Click the test window once, please.", flush=True)
            until(in_front, 20)
        if in_front():
            before = state()
            page("const ed = v.dom.querySelector('.cm-table-widget .cm-editor .cm-content'); ed.focus(); ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', code: 'End', bubbles: true, cancelable: true })); return 1;")
            time.sleep(0.3)
            VK_MENU, VK_RETURN, UP = 0x12, 0x0D, 0x0002
            for vk, flags in ((VK_MENU, 0), (VK_RETURN, 0), (VK_RETURN, UP), (VK_MENU, UP)):
                user32.keybd_event(vk, 0, flags, 0)
                time.sleep(0.05)
            time.sleep(0.3)
            page("document.execCommand('insertText', false, 'five'); return 1;")
            check("a real Alt+Enter puts <br> in the cell", until(lambda: row() == "| alpha | one<br>two<br />three<br>four<br>five |"), repr(row()))
            check("and the window stays as it was", state() == before and user32.GetForegroundWindow() == found[0], f"{before} -> {state()}")
        else:
            zbtest.skip("a real Alt+Enter puts <br> in the cell", "the app window did not come to the front and no click came within 20 s, so the real Alt+Enter was not sent")

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
