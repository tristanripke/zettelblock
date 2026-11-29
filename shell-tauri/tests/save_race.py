"""Live check of the save protocol (ARCHITECTURE.md 6.2), debug build.

The real app and page. A `changed` from the page that crosses a disk change must not
overwrite it. The crossing is forced: this script posts the page's `changed` itself through
the debug hook, so the timing does not depend on luck. It sends no key input.

    npm run build (in web), then cargo build -p zettelblock-app -p zblock
    python shell-tauri/tests/save_race.py
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails, until  # noqa: E402

INSTANCE = zbtest.unique_instance("saverace")


work = zbtest.work_folder("saverace")
path = os.path.join(work, "a.md")
with open(path, "w", encoding="utf-8", newline="\n") as f:
    f.write("O\n")


def disk():
    with open(path, encoding="utf-8") as f:
        return f.read()


with zbtest.app(INSTANCE, path, timeout=90) as (proc, c):
    until(lambda: zbtest.tab_of(c, path), 60)
    time.sleep(0.6)
    tab = zbtest.tab_of(c, path)

    def posted(kind):
        return [m for m in c.call("debug", {"action": "posted", "type": kind})["messages"] if m.get("docId") == tab]

    def changed(text, seq, version):
        c.call("debug", {"action": "postFromEditor", "message": {"type": "changed", "docId": tab, "text": text, "seq": seq, "version": version}})

    host = c.call("debug", {"action": "posted", "type": "host"})["messages"][-1]
    check("host announces writeAcks", host.get("writeAcks") is True, str(host.get("writeAcks")))
    check("open carries version 0", posted("open")[-1].get("version") == 0, str(posted("open")[-1].get("version")))

    # Rule 3: a normal autosave is acked with its seq.
    changed("O1\n", 1001, 0)
    check("a write is acked with written", until(lambda: any(m.get("seq") == 1001 for m in posted("written"))) and disk() == "O1\n", disk())

    # An agent writes B. The watcher reports it as external version 1, with the last written seq.
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("B\n")
    check("the outside change goes to the page as version 1", until(lambda: any(m.get("version") == 1 and m.get("text") == "B\n" for m in posted("external"))), str(posted("external")[-1:]))
    ext = [m for m in posted("external") if m.get("version") == 1][-1]
    check("its ackSeq is the last written seq", ext.get("ackSeq") == 1001, str(ext.get("ackSeq")))

    # Rule 1: a change made before the page merged B.
    acks = len(posted("written"))
    changed("A\n", 1002, 0)
    time.sleep(0.6)
    check("a changed of an older version does not overwrite the disk", disk() == "B\n", repr(disk()))
    check("and is not acked", len(posted("written")) == acks)

    # Rule 2: another write that the watcher has not reported yet, then at once a changed.
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("C\n")
    changed("A and B\n", 1003, 1)
    time.sleep(0.6)
    check("a changed that meets an unreported disk change does not overwrite it", disk() == "C\n", repr(disk()))
    check("the Shell sends that text as version 2", any(m.get("version") == 2 and m.get("text") == "C\n" for m in posted("external")), str([(m.get("version"), m.get("text")) for m in posted("external")]))
    time.sleep(1.0)
    check("the late watcher event is no second external", sum(1 for m in posted("external") if m.get("text") == "C\n") == 1)

    # The page's merge with version 2 is written.
    changed("A, B and C\n", 1004, 2)
    check("the merge with the newest version is written and acked", until(lambda: disk() == "A, B and C\n") and any(m.get("seq") == 1004 for m in posted("written")), repr(disk()))

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
