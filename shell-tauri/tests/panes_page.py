"""Live check of the panes on the page, debug build.

The real app, the real zblock and the real page, on a separate instance: the tree of the Shell must draw, and
the page's moves must come back. It sends no key input. A tab drag here is made of pointer events in the page, so
a drag by hand still needs its own look. Build the page first, then the app:

    cd web && npm run build
    cargo build -p zettelblock-app -p zblock
    python shell-tauri/tests/panes_page.py
"""
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

ZBLOCK = zbtest.zblock_path()
INSTANCE = zbtest.unique_instance("panespage")
ENV = zbtest.app_env(INSTANCE)


def zb(*args):
    r = subprocess.run([ZBLOCK, *args], env=ENV, capture_output=True, text=True, encoding="utf-8", timeout=60)
    return r.returncode, r.stdout.strip(), r.stderr.strip()


work = zbtest.work_folder("panes-page")
names = {n: os.path.join(work, n + ".md") for n in "abcde"}
for n, path in names.items():
    with open(path, "w", encoding="utf-8") as f:
        f.write(f"# {n}\n\n" + "Some text.\n\n" * 200)

def page(script):
    """A JSON value from the page, after the last messages had time to arrive."""
    time.sleep(0.25)
    return json.loads(zbtest.page_eval(c, "JSON.stringify((() => { %s })())" % script))


STATE = """
const q = (s) => document.querySelector(s);
const qa = (s) => [...document.querySelectorAll(s)];
const rect = (e) => e.getBoundingClientRect();
return {
  panes: qa('.zb-pane').length,
  dividers: qa('.zb-divider').length,
  bars: qa('.zb-chrome .zb-bar').length,
  lowerBars: qa('.zb-pane-bar:not([hidden])').length,
  tiled: !!q('.zb-chrome.is-tiled'),
  active: qa('.zb-view.is-active').map((v) => v.dataset.docId).length,
  focused: qa('.zb-strip.is-focused').length,
  // The first bar starts after the leaf. The others start where their panes start.
  aligned: qa('.zb-chrome .zb-bar').every((b, i) => i === 0 ? rect(b).left >= rect(q(`.zb-pane[data-pane="${b.dataset.pane}"]`)).left - 1 : Math.abs(rect(b).left - rect(q(`.zb-pane[data-pane="${b.dataset.pane}"]`)).left) < 1),
  docsInBodies: qa('.zb-view').every((v) => v.parentElement.classList.contains('zb-pane-body')),
  maxButton: !!q('.zb-control-maximize'),
};
"""

with zbtest.app(INSTANCE, names["a"], timeout=90) as (proc, c):
    for _ in range(600):
        if zbtest.tab_of(c, names["a"]):
            break
        time.sleep(0.1)
    zb("open", names["b"], names["c"], names["d"])
    s = page(STATE)
    check("one pane: the row is as it was", s["panes"] == 1 and s["dividers"] == 0 and not s["tiled"] and s["docsInBodies"], str(s))

    code, _, err = zb("open", names["b"], "--right", names["a"])
    check("zblock open --right works", code == 0, err)
    s = page(STATE)
    check("an agent's split draws two panes", s["panes"] == 2 and s["dividers"] == 1 and s["tiled"] and s["bars"] == 2, str(s))
    check("the bars lie over their panes, and both panes show a document", s["aligned"] and s["active"] == 2, str(s))
    # The desktop decides the buttons: a Linux desktop can show only close.
    desktop_buttons = c.call("debug", {"action": "posted", "type": "windowState"})["messages"][-1]["buttonLayout"]["buttons"]
    zbtest.page_eval(c, "window.__zbButtons = %d; 0" % len(desktop_buttons))
    check("the window buttons are still there", s["maxButton"] or "maximize" not in desktop_buttons, str(s))

    code, _, err = zb("open", names["c"], "--below", names["b"])
    s = page(STATE)
    check("a pane below has its own tab bar", code == 0 and s["panes"] == 3 and s["lowerBars"] == 1 and s["bars"] == 2, f"{s} {err}")

    # The page's own move: a tab dragged to an edge of another pane, with pointer events.
    drag = """
    const tab = document.querySelector('.zb-pane-bar:not([hidden]) .zb-tab');
    const list = tab.closest('.zb-tabs');
    const body = document.querySelector('.zb-chrome .zb-bar').dataset.pane;
    const box = document.querySelector(`.zb-pane[data-pane="${body}"] .zb-pane-body`).getBoundingClientRect();
    const t = tab.getBoundingClientRect();
    const fire = (type, target, x, y) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y, pointerId: 21 }));
    fire('pointerdown', tab, t.left + 10, t.top + 10);
    fire('pointermove', list, box.left + box.width / 2, box.top + box.height - 4);
    const lit = !!document.querySelector('.zb-drop-zone.is-on');
    fire('pointerup', list, box.left + box.width / 2, box.top + box.height - 4);
    return { lit };
    """
    r = page(drag)
    check("a tab drag lights the zone", r["lit"], str(r))
    s = page(STATE)
    check("the drop reaches the Shell and comes back as a new tree", s["panes"] == 3 and s["lowerBars"] >= 1, str(s))
    code, out, _ = zb("panes")
    check("zblock panes reports the panes", code == 0 and "showing" in out, out[:160])

    # A zblock call that names no tab lands in the focused tab the user is working in.
    # The Shell must know that tab after a click, also in a narrow window.
    def shell_active():
        return json.loads(zb("tabs", "--json")[1])["activeTabId"]

    click_first = """
    const pane = document.querySelector('.zb-pane:not(.is-focused) .zb-pane-body');
    pane.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 5, clientY: 5, pointerId: 22 }));
    return pane.querySelector('.zb-view.is-active').dataset.docId;
    """
    wanted = page(click_first)
    time.sleep(0.25)
    check("a click in another pane tells the Shell the focused tab", shell_active() == wanted, f"{shell_active()} / {wanted}")
    solo_doc = "const e = document.querySelector('.zb-pane.is-solo .zb-view.is-active'); return e ? e.dataset.docId : null;"
    zbtest.page_eval(c, "document.body.style.width = '640px'; 0")
    time.sleep(0.3)
    check("in a narrow window the Shell's focused tab is the one that shows", page(solo_doc) == shell_active(), f"{page(solo_doc)} / {shell_active()}")
    code, _, err = zb("focus", names["a"])
    time.sleep(0.3)
    check("in a narrow window zblock focus brings a hidden pane", code == 0 and page(solo_doc) == shell_active(), f"{page(solo_doc)} / {shell_active()} {err}")
    zbtest.page_eval(c, "document.body.style.width = ''; 0")

    # The divider line must sit at the same x as the tab bar edge, in the same box.
    lines = """
    const row = [...document.querySelectorAll('.zb-row-divider')].map((d) => d.getBoundingClientRect().left);
    const body = [...document.querySelectorAll('.is-row > .zb-divider')].map((d) => d.getBoundingClientRect().left);
    return { row, body, scale: devicePixelRatio, same: row.length > 0 && row.every((x) => body.some((y) => Math.abs(x - y) < 0.02)) };
    """
    s = page(lines)
    check("the divider in the title row lies exactly over the one below", s["same"], str(s))

    # Selecting a tab must show it, also with two tabs in a narrow bar.
    # Two tabs in that bar, so it has to scroll.
    zb("open", names["e"], "--with", names["d"])
    zbtest.page_eval(c, "document.body.style.width = '900px'; 0")
    pick = """
    const fullest = [...document.querySelectorAll('.zb-chrome .zb-bar .zb-tabs')].sort((a, b) => b.children.length - a.children.length || a.clientWidth - b.clientWidth)[0];
    return { tabs: [...fullest.querySelectorAll('.zb-tab')].map((t) => t.dataset.tab), list: fullest.clientWidth };
    """
    picked = page(pick)
    click_tab = """
    const tab = document.querySelector('.zb-tab[data-tab="%s"]');
    const r = tab.getBoundingClientRect();
    const fire = (type) => tab.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: r.left + 5, clientY: r.top + 5, pointerId: 23 }));
    fire('pointerdown'); fire('pointerup');
    return 1;
    """
    in_view = """
    const tab = document.querySelector('.zb-tab[data-tab="%s"]');
    const l = tab.closest('.zb-tabs').getBoundingClientRect();
    const r = tab.getBoundingClientRect();
    const x = tab.querySelector('.zb-close').getBoundingClientRect();
    return { ok: r.left >= l.left - 0.5 && r.right <= l.right + 0.5 && x.right <= l.right + 0.5, tab: r.width, list: l.width };
    """
    for tab in picked["tabs"]:
        page(click_tab % tab)
        v = page(in_view % tab)
        check(f"a selected tab in a narrow bar is fully in view, with its close button ({tab})", v["ok"], str(v))
    zbtest.page_eval(c, "document.body.style.width = ''; 0")

    # An untitled sheet with text cannot autosave: it stays unsaved, and its tab shows the dot.
    zb("new", "--focus")
    time.sleep(0.5)
    dirty_state = """
    const tabs = [...document.querySelectorAll('.zb-tab.is-dirty')];
    return { count: tabs.length, shown: tabs.every((t) => getComputedStyle(t.querySelector('.zb-dirty')).display === 'block'), where: tabs.map((t) => t.closest('.zb-chrome') ? 'row' : 'lower') };
    """
    d = page(dirty_state)
    check("a new empty untitled tab has no dot", d["count"] == 0, str(d))

    # Unsaved files get a closing confirmation. The real dialog of the Shell, Cancel keeps the tab.
    sheet = page("return window.zettelblock.ui.tabs.activeTabId;")
    zbtest.page_eval(c, "window.zettelblock.docs.get('%s').view.dispatch({ changes: { from: 0, insert: 'Some unsaved text.' } }); 0" % sheet)
    time.sleep(0.5)
    d = page(dirty_state)
    check("the first text brings the dot, in the bars", d["count"] >= 1 and d["shown"], str(d))
    paths_to_close = {
        "the x on the tab": "document.querySelector('.zb-tab[data-tab=\"%s\"] .zb-close').click();" % sheet,
        "a middle click": "document.querySelector('.zb-tab[data-tab=\"%s\"]').dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));" % sheet,
        "Ctrl+W": "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ctrlKey: true, bubbles: true, cancelable: true }));",
    }
    for what, act in paths_to_close.items():
        zbtest.page_eval(c, "(() => { %s return 0; })()" % act)
        time.sleep(0.6)
        ask = page("""
        const shown = !!document.querySelector('.zb-dialog-backdrop:not([hidden])');
        const choices = [...document.querySelectorAll('.zb-dialog-button')].map((b) => b.dataset.choice);
        [...document.querySelectorAll('.zb-dialog-button')].find((b) => b.dataset.choice === 'cancel')?.click();
        return { shown, choices };
        """)
        time.sleep(0.4)
        still = page("return !!document.querySelector('.zb-tab[data-tab=\"%s\"]');" % sheet)
        check(f"{what} asks, and Cancel keeps the tab", ask["shown"] and {"save", "discard", "cancel"} <= set(ask["choices"]) and still, str(ask))
    code, _, err = zb("close")
    still = page("return !!document.querySelector('.zb-tab[data-tab=\"%s\"]');" % sheet)
    check("an agent's close does not discard the text of an untitled tab", code != 0 and still, err[:100])

    # A pane must not push the chrome aside. The page at small widths, 3 across.
    code, _, err = zb("open", names["e"], "--left", names["a"])
    code2, out2, _ = zb("tabs")
    small = """
    const q = (s) => document.querySelector(s);
    const qa = (s) => [...document.querySelectorAll(s)];
    const box = (e) => e.getBoundingClientRect();
    const row = box(q('.zb-chrome'));
    const parts = qa('.zb-chrome > .zb-controls, .zb-chrome > .zb-cog');
    const buttons = qa('.zb-control');
    const clear = qa('.zb-chrome .zb-bar').every((b) => parts.every((p) => box(b).width === 0 || box(b).right <= box(p).left + 0.5 || box(b).left >= box(p).right - 0.5));
    const inside = !q('.zb-chrome.is-tiled') || qa('.zb-chrome .zb-bar').every((bar) => {
      const items = [...bar.querySelectorAll('.zb-new, .zb-strip.is-overflowing .zb-arrow')];
      return items.every((a, i) => box(a).right <= box(bar).right + 0.5 && items.slice(i + 1).every((b) => box(a).right <= box(b).left + 0.5 || box(b).right <= box(a).left + 0.5));
    });
    return { across: qa('.zb-chrome .zb-bar').length, panes: qa('.zb-pane').length, collapsed: !!q('.zb-panes.is-collapsed'),
      controls: parts.length >= 2 && parts.every((p) => box(p).right <= row.right + 0.5 && box(p).left >= row.left - 0.5),
      buttons: buttons.length === window.__zbButtons && buttons.every((b) => box(b).right <= row.right + 0.5 && box(b).width >= 20), clear, inside };
    """
    for width in (1000, 900, 800, 730, 640):
        zbtest.page_eval(c, "document.body.style.width = '%dpx'; 0" % width)
        s = page(small)
        check(f"{width} px: the window controls are whole and nothing overlaps", s["controls"] and s["buttons"] and s["clear"] and s["inside"], str(s))
    zbtest.page_eval(c, "document.body.style.width = ''; 0")
    zb("close", names["e"])

    # Back to the Shell's rule: closing the last tab of a pane removes it.
    code, _, err = zb("close", names["c"])
    s = page(STATE)
    check("closing the last tab of a pane removes the pane", code == 0 and s["panes"] == 2, f"{s} {err}")

print("FAILED:" if fails else "OK", fails if fails else "")
sys.exit(zbtest.exit_code())
