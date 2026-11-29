"""Live check of basic HTML in markdown and the Render HTML switch (ARCHITECTURE.md 5.1), debug
build. A file with an HTML block opens in the real app: it renders, a click into an HTML table cell keeps the column
widths, the global setting turns it off and on, the tab
menu gives the tab its own choice, and that choice is still there after a restart. The text is made up.

    npm run build (in web), then cargo build -p zettelblock-app
    python shell-tauri/tests/html_page.py
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

INSTANCE = zbtest.unique_instance("htmlpage")


def until(test, seconds=6.0):
    return zbtest.until(test, seconds, step=0.1)


TEXT = (
    "# Page\n\n"
    '<h2>Gift ideas</h2><br><p>Plain words with <strong>strong</strong> and <a href="https://example.com/shoes">a shop link</a>.</p><ul><li>one</li><li>two</li></ul>\n\n'
    "<p>Kept</p><script>window.__zbPwned = 1</script>\n\n"
    "A markdown line with <b>inline</b> tags.\n\n"
    "| Row | EN | DE |\n| --- | --- | --- |\n"
    '| 1 | <h2>Ideas</h2><br><p>Words and a <a href="https://example.com/en">link</a>.</p><br><h2>More</h2><p>Some <strong>bold</strong>.</p> | <h2>Ideen</h2><br><p>Worte und ein <a href="https://example.com/de">Link</a>.</p> |\n\n'
    "The end.\n"
)
work = zbtest.work_folder("htmlpage")
path = os.path.join(work, "page.md")
with open(path, "w", encoding="utf-8", newline="\n") as f:
    f.write(TEXT)


def shown(c):
    """Waits until the file shows in its tab, and a moment for the page to draw it."""
    until(lambda: zbtest.tab_of(c, path), 60)
    time.sleep(1.2)


def page(c, script):
    tab = zbtest.tab_of(c, path)
    pre = "const zb = window.zettelblock; const d = zb.docs.get(%s) ?? zb.active(); const v = d.view;" % json.dumps(tab)
    return json.loads(zbtest.page_eval(c, "JSON.stringify((() => { %s %s })())" % (pre, script)))


STATE = """
v.dispatch({ selection: { anchor: v.state.doc.length } });
const b = v.dom.querySelector('.cm-html-block:not(.is-cell)');
const cell = [...v.dom.querySelectorAll('.cm-table-widget td')].find((c) => c.textContent.startsWith('Ideas') || c.textContent.startsWith('<h2>Ideas'));
const inline = [...v.dom.querySelectorAll('.cm-html-block')].find((x) => x.textContent.startsWith('A markdown line'));
return {
  cellH2: cell ? cell.querySelectorAll('.cm-html-block.is-cell h2').length : -1,
  cellLink: cell?.querySelector('.cm-rendered-link')?.dataset.linkTarget ?? null,
  cellRaw: cell ? cell.textContent.includes('<h2>') : null,
  inlineB: !!inline?.querySelector('b'),
  block: !!b,
  h2: !!b?.querySelector('h2'),
  strong: !!b?.querySelector('p strong'),
  li: b ? b.querySelectorAll('li').length : 0,
  link: b?.querySelector('.cm-rendered-link')?.dataset.linkTarget ?? null,
  source: v.contentDOM.textContent.includes('<h2>Gift ideas</h2>'),
  script: v.contentDOM.textContent.includes('<script>'),
  pwned: window.__zbPwned ?? null,
  own: d.hasOwnRenderHtml,
};
"""

TAB_MENU = """
const tab = document.querySelector('.zb-tab[data-tab="' + TAB + '"]') ?? document.querySelector('.zb-tab.is-active');
const r = tab.getBoundingClientRect();
tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10, button: 2 }));
const item = [...document.querySelectorAll('.zb-menu-item')].find((i) => /Render HTML|HTML darstellen/.test(i.textContent));
const checked = item ? item.getAttribute('aria-checked') : null;
item?.click();
return checked;
"""

# A click into the HTML cell opens its source, and the columns keep their widths (the source is longer).
PRESS = """
const widths = [...v.dom.querySelectorAll('.cm-table-widget th')].map((th) => th.getBoundingClientRect().width);
const td = [...v.dom.querySelectorAll('.cm-table-widget td')].find((c) => c.textContent.startsWith('Ideas'));
const r = td.getBoundingClientRect();
const at = { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 12, button: 0 };
td.dispatchEvent(new MouseEvent('mousedown', at));
td.dispatchEvent(new MouseEvent('mouseup', at));
return widths;
"""

OPENED = """
const widths = [...v.dom.querySelectorAll('.cm-table-widget th')].map((th) => th.getBoundingClientRect().width);
const ed = v.dom.querySelector('.cm-table-widget .cm-editor .cm-content');
const source = ed ? ed.textContent : null;
ed?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
v.dispatch({ selection: { anchor: v.state.doc.length } });
return { widths, source };
"""

try:
    # The first start keeps its folders: after the restart the tab must still have its own choice.
    with zbtest.app(INSTANCE, path, timeout=90, keep_settings=True) as (proc, c):
        shown(c)
        s = page(c, STATE)
        check("an HTML block renders: heading, bold, list and link", s["block"] and s["h2"] and s["strong"] and s["li"] == 2 and s["link"] == "https://example.com/shoes", str(s))
        check("a block with a script stays its source, and the script did not run", s["script"] and s["pwned"] is None, str(s))
        check("a table cell with an HTML body renders its headings and link", s["cellH2"] == 2 and s["cellLink"] == "https://example.com/en" and s["cellRaw"] is False, str(s))
        check("a markdown line with an HTML tag renders it", s["inlineB"], str(s))
        before = page(c, PRESS)
        time.sleep(0.4)
        opened = page(c, OPENED)
        same = len(before) == len(opened["widths"]) and all(abs(a - b) < 0.5 for a, b in zip(before, opened["widths"]))
        check("a click into the HTML cell opens its source and the columns keep their widths", (opened["source"] or "").startswith("<h2>Ideas</h2>") and same, f"{before} to {opened}")
        time.sleep(0.3)
        settings = c.call("getSettings")
        check("the setting renderHtml is on by default", settings.get("renderHtml") is True, str(settings.get("renderHtml")))

        c.call("updateSettings", {"renderHtml": False})
        check("with the setting off, the block shows its source", until(lambda: not page(c, STATE)["block"] and page(c, STATE)["source"]), str(page(c, STATE)))
        check("and the table cell shows its source", page(c, STATE)["cellRaw"] is True, str(page(c, STATE)))
        c.call("updateSettings", {"renderHtml": True})
        check("with the setting on, it renders again", until(lambda: page(c, STATE)["block"]))

        tab = zbtest.tab_of(c, path)
        was = page(c, TAB_MENU.replace("TAB", json.dumps(tab)))
        check("the tab menu has Render HTML checked, and turns it off for this tab", was == "true" and until(lambda: not page(c, STATE)["block"]), str(was))
        check("the setting stays on", c.call("getSettings").get("renderHtml") is True)
        time.sleep(2.0)  # the view state goes to the Shell a second after the change

    # After a restart, the tab keeps its own choice. A change of the setting does not touch it.
    with zbtest.app(INSTANCE, path, timeout=90) as (proc, c):
        shown(c)
        s = page(c, STATE)
        check("after a restart, the tab still shows the source (its own choice)", not s["block"] and s["source"] and s["own"] is True, str(s))
        c.call("updateSettings", {"renderHtml": False})
        time.sleep(0.5)
        c.call("updateSettings", {"renderHtml": True})
        time.sleep(0.5)
        check("a change of the setting leaves the tab's own choice alone", not page(c, STATE)["block"])
finally:
    # The folders of the first start stay for the restart. Should the script stop in between, they go here.
    zbtest.remove_instance_folders(INSTANCE)

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
