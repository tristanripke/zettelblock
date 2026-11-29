"""Live check of a page reload (F5), debug build. The page must come back with its tabs after each reload. The
page sent `ready` without waiting for editor_connect, and the Shell runs the two calls on different threads: when
`ready` came first, the Shell sent the whole state into the old channel and the page stayed blank. The text is made up.

    npm run build (in web), then cargo build -p zettelblock-app
    python shell-tauri/tests/reload_page.py
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

INSTANCE = zbtest.unique_instance("reloadpage")
RELOADS = int(os.environ.get("ZB_RELOADS", "12"))


def until(test, seconds=6.0):
    """Like zbtest.until, but a call that fails while the page reloads counts as not yet."""
    end = time.time() + seconds
    while time.time() < end:
        try:
            if test():
                return True
        except Exception:
            pass
        time.sleep(0.1)
    return test()


work = zbtest.work_folder("reload")
paths = []
for i in range(5):
    path = os.path.join(work, f"note{i}.md")
    rows = "\n".join(f"| row {r} | <h3>Title {r}</h3><p>Words for cell {r}.</p> |" for r in range(40))
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(f"# Note {i}\n\n" + "Some words to fill a paragraph. " * 200 + "\n\n| A | B |\n| --- | --- |\n" + rows + "\n")
    paths.append(path)

STATE = "JSON.stringify({ tabs: document.querySelectorAll('.zb-tab').length, active: !!window.zettelblock?.active?.() })"

with zbtest.app(INSTANCE, *paths, timeout=90) as (proc, c):
    until(lambda: all(zbtest.tab_of(c, p) for p in paths), 60)
    shown = lambda: zbtest.page_eval(c, STATE) == '{"tabs":5,"active":true}'  # noqa: E731
    check("the five tabs show", until(shown, 20), zbtest.page_eval(c, STATE))
    blank = []
    for n in range(1, RELOADS + 1):
        zbtest.page_eval(c, "setTimeout(() => location.reload(), 30); 1")
        time.sleep(0.5)
        if not until(shown, 10):
            blank.append(n)
    check(f"after each of {RELOADS} reloads, the page shows its tabs again", not blank, f"blank after reload {blank}")
    check("the app still runs", proc.poll() is None)

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
