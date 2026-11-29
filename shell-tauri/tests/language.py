"""The UI language of the Shell (ARCHITECTURE.md 20), against a debug build.

1. `host` carries `locale`, and getSettings has `language` ("system" by default).
2. language "de": the menu bar (built, not shown, through the debug hook menuCheck) has the
   German titles of the catalog, and an error that the page gets is German, while the same
   error to an agent stays English (20.3).
3. language "en": the titles and the page error are English again. A bad value is an error.

No real key input: it uses the control channel and the page's own shellCall only.
Usage: python language.py --app <debug program>   (a test instance of its own)
"""
import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

INSTANCE = zbtest.unique_instance("language")


def catalog(lang):
    with open(os.path.join(zbtest.REPO, "publishing", "copy", "i18n", f"{lang}.json"), encoding="utf-8") as f:
        return json.load(f)


def menu_titles(c):
    return [m["menu"] for m in c.call("debug", {"action": "menuCheck"})["menus"]]


def page_rename_error(c, tab, name):
    """The error text that the page gets for a rename to `name`, or "ok"."""
    zbtest.page_eval(c, "window.__zbR = undefined; window.zettelblock.shellCall('rename', { tabId: %s, name: %s })"
                     ".then(() => window.__zbR = 'ok', e => window.__zbR = String(e && e.message || e)); 0"
                     % (json.dumps(tab), json.dumps(name)))
    for _ in range(100):
        r = zbtest.page_eval(c, "window.__zbR === undefined ? null : window.__zbR")
        if r is not None:
            return r
        time.sleep(0.05)
    return None


def agent_rename_error(c, tab, name):
    try:
        c.call("rename", {"tabId": tab, "name": name})
        return "ok"
    except RuntimeError as e:
        return str(e)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--app", required=True)
    app = os.path.abspath(ap.parse_args().app)
    en, de = catalog("en"), catalog("de")
    work = zbtest.work_folder("lang")
    a, b = os.path.join(work, "a.md"), os.path.join(work, "b.md")
    for p in (a, b):
        with open(p, "w", encoding="utf-8") as f:
            f.write("# " + os.path.basename(p) + "\n")
    with zbtest.app(INSTANCE, a, program=app, timeout=90) as (proc, c):
        tab = None
        for _ in range(600):
            tab = zbtest.tab_of(c, a)
            if tab:
                break
            time.sleep(0.1)
        zbtest.wait_text(c, tab, contains="a.md", timeout=60)
        host = [m for m in c.call("debug", {"action": "posted", "type": "host"})["messages"]]
        check("host carries locale", bool(host) and "locale" in host[-1], json.dumps(host[-1] if host else None))
        check("getSettings has language, system by default", c.call("getSettings").get("language") == "system")

        english_error = en["native.shell.x_already_exists_in_this"].replace("{file_name}", "b.md")
        german_error = de["native.shell.x_already_exists_in_this"].replace("{file_name}", "b.md")

        c.call("updateSettings", {"language": "de"})
        check("language de is kept", c.call("getSettings").get("language") == "de")
        titles = menu_titles(c)
        check("the menu bar has the German titles", de["native.menu_bar.file"] in titles and de["native.menu_bar.edit"] in titles, ", ".join(titles))
        check("the page gets the German error", page_rename_error(c, tab, "b.md") == german_error, page_rename_error(c, tab, "b.md") or "")
        check("an agent gets the English error", agent_rename_error(c, tab, "b.md") == english_error, agent_rename_error(c, tab, "b.md"))
        before = {t["tabId"] for t in c.call("listTabs")["tabs"]}
        c.call("new", {})
        made = [t for t in c.call("listTabs")["tabs"] if t["tabId"] not in before]
        # "Ask each time" is the default (14.1): the new sheet is an untitled tab with no file.
        name = (os.path.basename(made[0]["path"]) if made[0].get("path") else made[0].get("title", "")) if made else ""
        check("a new sheet has the German name", name.startswith(de["native.tabs.untitled"]), name)

        c.call("updateSettings", {"language": "en"})
        titles = menu_titles(c)
        check("language en: English menu titles", en["native.menu_bar.file"] in titles and de["native.menu_bar.file"] not in titles, ", ".join(titles))
        check("language en: the page gets the English error", page_rename_error(c, tab, "b.md") == english_error)
        try:
            c.call("updateSettings", {"language": "fr"})
            check("language fr is an error", False)
        except RuntimeError as e:
            check("language fr is an error", "language" in str(e), str(e))
        c.call("updateSettings", {"language": "system"})
    print("FAILS:", fails)
    return zbtest.exit_code()


if __name__ == "__main__":
    sys.exit(main())
