"""Live check: undo and redo of a table edit keep the view at the table, debug build. A long file with a table in the middle opens in the real app. The page types into a cell
(no key input from outside), then Ctrl+Z and Ctrl+Y, and the scroll position is read after each step.

    npm run build (in web), then cargo build -p zettelblock-app
    python shell-tauri/tests/undo_page.py
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

INSTANCE = zbtest.unique_instance("undopage")


def filler(n, word):
    return "\n\n".join(f"{word} paragraph {i + 1} with some words to fill the line." for i in range(n))


# The table is far taller than the window, and the edit is near its top (Ctrl+Z took the view to the bottom of the table).
ROWS = [f"| row{i} | value {i} |" for i in range(80)]
TEXT = "\n".join(["# Long", "", filler(60, "Before"), "", "| Name | Value |", "| --- | --- |", "| alpha | one |", "| beta | two |", *ROWS, "", "Middle line.", "", filler(60, "After"), ""])
work = zbtest.work_folder("undopage")
path = os.path.join(work, "long.md")
with open(path, "w", encoding="utf-8", newline="\n") as f:
    f.write(TEXT)

# Steps run in the page one by one. Each returns the scroll position and where the focus is.
STEP = r"""
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const zb = window.zettelblock;
  const d = zb.docs.get(TAB) ?? zb.active();
  const v = d.view;
  const cell = () => v.dom.querySelector('.cm-table-widget .cm-content');
  const mod = (t, k) => t.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: 'Key' + k.toUpperCase(), ctrlKey: true, bubbles: true, cancelable: true }));
  const step = STEPNAME;
  if (step === 'setup') {
    v.focus();
    v.dispatch({ selection: { anchor: v.state.doc.length }, scrollIntoView: true });
    await sleep(300);
    const at = v.state.doc.toString().indexOf('| Name');
    v.dispatch({ effects: v.constructor.scrollIntoView(at, { y: 'start', yMargin: 60 }) });
    await sleep(400);
    const td = [...v.dom.querySelectorAll('.cm-table-widget td')].find((c) => c.textContent === 'one');
    const r = td.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, clientX: r.right - 4, clientY: r.top + r.height / 2, button: 0 };
    td.dispatchEvent(new MouseEvent('mousedown', o));
    td.dispatchEvent(new MouseEvent('mouseup', o));
    await sleep(300);
    cell().focus();
    document.execCommand('insertText', false, ' more');
    await sleep(900);
  } else if (step === 'undo') {
    mod(document.activeElement ?? v.contentDOM, 'z');
  } else if (step === 'redo') {
    mod(document.activeElement ?? v.contentDOM, 'y');
  }
  await sleep(500);
  const ed = v.dom.querySelector('.cm-table-widget .cm-editor');
  const er = ed ? ed.getBoundingClientRect() : null;
  const box = v.scrollDOM.getBoundingClientRect();
  window.__zbUndo = JSON.stringify({
    cellInView: !!er && er.bottom > box.top && er.top < box.bottom,
    tableTaller: v.dom.querySelector('.cm-table-widget').getBoundingClientRect().height > v.scrollDOM.clientHeight,
    top: Math.round(v.scrollDOM.scrollTop),
    max: Math.round(v.scrollDOM.scrollHeight - v.scrollDOM.clientHeight),
    row: v.state.doc.toString().split('\n').find((l) => l.startsWith('| alpha')),
    inCell: !!document.activeElement?.closest('.cm-table-widget'),
    head: v.state.selection.main.head,
  });
})().catch((e) => (window.__zbUndo = JSON.stringify({ error: String(e) })));
0
"""

with zbtest.app(INSTANCE, path, timeout=90) as (proc, c):
    for _ in range(600):
        if zbtest.tab_of(c, path):
            break
        time.sleep(0.1)
    time.sleep(1.5)
    tab = zbtest.tab_of(c, path)

    def run(name):
        zbtest.page_eval(c, "window.__zbUndo = undefined; 0")
        zbtest.page_eval(c, STEP.replace("TAB", json.dumps(tab)).replace("STEPNAME", json.dumps(name)))
        for _ in range(200):
            r = zbtest.page_eval(c, "window.__zbUndo === undefined ? null : window.__zbUndo")
            if r is not None:
                return json.loads(r)
            time.sleep(0.05)
        return {"error": "no result"}

    s = run("setup")
    print("STEP setup", s, flush=True)
    u = run("undo")
    print("STEP undo", u, flush=True)
    r = run("redo")
    print("STEP redo", r, flush=True)
    near = lambda a: "error" not in a and "error" not in s and abs(a["top"] - s["top"]) < 120  # noqa: E731
    check("the table is taller than the window, and the cell edit is in the file text", s.get("tableTaller") is True and s.get("row") == "| alpha | one more |", str(s))
    check("Ctrl+Z undoes it and keeps the edited cell in view", u.get("row") == "| alpha | one |" and near(u) and u.get("cellInView") is True, f"{s.get('top')} -> {u.get('top')} of {u.get('max')}")
    check("after Ctrl+Z the focus is in the cell", u.get("inCell") is True, str(u))
    check("Ctrl+Y redoes it and keeps the edited cell in view", r.get("row") == "| alpha | one more |" and near(r) and r.get("cellInView") is True, f"{s.get('top')} -> {r.get('top')} of {r.get('max')}")

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
