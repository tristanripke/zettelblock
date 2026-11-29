"""Live check of table sizes and undo (ARCHITECTURE.md 12.1), debug build. Drag two column
borders, insert a column in the middle, then Ctrl+Z and Ctrl+Y: the widths come back with the text. A table without dragged widths keeps its measured widths after typing in a cell.
The text is made up.

    npm run build (in web), then cargo build -p zettelblock-app
    python shell-tauri/tests/table_sizes_page.py
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

INSTANCE = zbtest.unique_instance("tablesizes")


TEXT = "# Sizes\n\n| A | B | C |\n| --- | --- | --- |\n| a1 | b1 | c1 |\n| a2 | b2 | c2 |\n\nAfter the table.\n\n| Name | Notes |\n| --- | --- |\n| a | short |\n\nThe end.\n"
work = zbtest.work_folder("tablesizes")
path = os.path.join(work, "sizes.md")
with open(path, "w", encoding="utf-8", newline="\n") as f:
    f.write(TEXT)

PRE = """
const zb = window.zettelblock; const d = zb.active(); const v = d.view;
const widget = (n) => v.dom.querySelectorAll('.cm-table-widget')[n];
const widths = (n) => [...widget(n).querySelectorAll('th')].map((th) => Math.round(th.getBoundingClientRect().width));
const mouse = (el, type, x, y, extra) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...(extra || {}) }));
const key = (k) => (document.activeElement || v.contentDOM).dispatchEvent(new KeyboardEvent('keydown', { key: k, code: 'Key' + k.toUpperCase(), ctrlKey: true, bubbles: true, cancelable: true }));
"""


def page(c, script):
    return json.loads(zbtest.page_eval(c, "JSON.stringify((() => { %s %s })())" % (PRE, script)))


def hover(col):
    return """
const th = widget(0).querySelectorAll('th')[%d]; const b = th.getBoundingClientRect();
mouse(widget(0).querySelector('.cm-table-gutter'), 'mousemove', b.right - 1, b.top + 8);
return [b.right - 1, b.top + 8];
""" % col


def press(x, y, dx):
    return """
const zone = widget(0).querySelector('.cm-table-resize-col');
mouse(zone, 'mousedown', %f, %f);
mouse(document, 'mousemove', %f, %f, { buttons: 1 });
mouse(document, 'mouseup', %f, %f);
return widths(0);
""" % (x, y, x + dx, y, x + dx, y)


MENU = """
const td = widget(0).querySelector('[data-row="1"][data-col="1"]'); const r = td.getBoundingClientRect();
td.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 8, button: 2 }));
const item = [...document.querySelectorAll('.zb-menu-item')].find((i) => /Insert column left|Spalte links einf/.test(i.textContent));
item?.click();
return !!item;
"""

with zbtest.app(INSTANCE, path, timeout=90) as (proc, c):
    end = time.time() + 60
    while time.time() < end and not zbtest.tab_of(c, path):
        time.sleep(0.2)
    time.sleep(1.5)
    page(c, "v.dispatch({ selection: { anchor: v.state.doc.length } }); return 1;")
    time.sleep(0.3)
    for col, dx in ((0, 50), (1, 110)):
        x, y = page(c, hover(col))
        time.sleep(0.1)
        page(c, press(x, y, dx))
        time.sleep(0.2)
    w = page(c, "return widths(0);")
    check("dragging two borders gives stored widths", page(c, "return widget(0).querySelector('table').classList.contains('has-widths');") and w[1] > w[0], str(w))
    check("the menu has Insert column left", page(c, MENU))
    time.sleep(0.4)
    inserted = page(c, "return widths(0);")
    check("the inserted column sits left of B, the others keep their widths", len(inserted) == 4 and inserted[0] == w[0] and inserted[2] == w[1] and inserted[3] == w[2], f"{w} to {inserted}")
    page(c, "key('z'); return 1;")
    time.sleep(0.4)
    undone = page(c, "return { w: widths(0), same: v.state.doc.toString() === %s };" % json.dumps(TEXT))
    check("Ctrl+Z gives back the text and the widths", undone["same"] and all(abs(a - b) <= 1 for a, b in zip(undone["w"], w)) and len(undone["w"]) == 3, f"{undone['w']} want {w}")
    page(c, "key('y'); return 1;")
    time.sleep(0.4)
    redone = page(c, "return widths(0);")
    check("Ctrl+Y inserts the column again with the same widths", redone == inserted, f"{redone} want {inserted}")

    # A table without dragged widths keeps its measured widths after typing in a cell.
    before = page(c, "return widths(1);")
    page(c, """
const td = widget(1).querySelector('[data-row="1"][data-col="1"]'); const r = td.getBoundingClientRect();
mouse(td, 'mousedown', r.right - 4, r.top + r.height / 2); mouse(td, 'mouseup', r.right - 4, r.top + r.height / 2); return 1;""")
    time.sleep(0.3)
    page(c, """
const ed = widget(1).querySelector('.cm-editor .cm-content'); ed.focus();
document.execCommand('insertText', false, ' and many more words to make this cell much longer than its column'.repeat(3)); return 1;""")
    time.sleep(0.3)
    page(c, "v.dispatch({ selection: { anchor: v.state.doc.length } }); v.contentDOM.focus(); return 1;")
    time.sleep(0.4)
    after = page(c, "return widths(1);")
    check("typing a long text and leaving the cell keeps the measured widths", all(abs(a - b) <= 1 for a, b in zip(before, after)), f"{before} to {after}")

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
