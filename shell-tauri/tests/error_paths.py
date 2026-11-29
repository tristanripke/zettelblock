"""Error paths of the Shell (ARCHITECTURE.md 18.10), over the control channel.

Runs one app in a test instance of its own and checks that each failure gives a
clear error, keeps the user's text, and leaves the file on disk whole:

- A save to a read-only file fails. The tab keeps its text and stays dirty, and
  the file on disk keeps the old text. After the user allows writes, the save works.
- A file with no read permission (Linux, macOS) gives an error on open.
- A file that is not text gives the error code fileNotText on open, and no tab.
- A path of more than 260 characters (Windows) opens, saves, and merges a change on disk.
- An unreachable network share (Windows) gives an error on open, without a long hang.
- A file that disappears shows deletedOnDisk. When it comes back, the tab follows it.
- A full disk (with --full-dir, a small file system that the caller mounted) fails
  the save. The tab keeps its text and the file on disk keeps the old text.

The other error paths have tests already: a locked file (web-integration.cs,
saveFailed), the three-way merge with unsaved text (tests/shell.cs), and the guards
for images and links (the Rust unit tests).

Usage: python error_paths.py --app <program> [--full-dir <folder on a small file system>]
"""
import argparse, os, stat, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import zbtest  # noqa: E402
from zbtest import check, fails, tab_of, wait_text  # noqa: E402

INSTANCE = zbtest.unique_instance("errorpaths")


def error_of(fn):
    try:
        fn()
        return None
    except RuntimeError as e:
        return str(e)


def tab_info(c, tab):
    return next((t for t in c.call("listTabs")["tabs"] if t["tabId"] == tab), None)


def open_tab(c, path):
    tab = c.call("open", {"paths": [path], "focus": True})["tabs"][0]["tabId"]
    wait_text(c, tab, contains=None)
    return tab


def edit(c, tab, old, new):
    c.call("editor", {"tabId": tab, "op": "replace", "args": {"oldText": old, "newText": new}})


def text_of(c, tab):
    return c.call("editor", {"tabId": tab, "op": "read"})["text"]


def disk(path):
    with open(path, encoding="utf-8") as fh:
        return fh.read()


def save(c, tab):
    try:
        c.call("editor", {"tabId": tab, "op": "flush"})
    except RuntimeError:
        pass
    c.call("save", {"tabId": tab})


def wait_until(fn, timeout=10.0):
    return bool(zbtest.until(fn, timeout))


def read_only_save(c, work):
    path = os.path.join(work, "read-only.md")
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("# Read only\n\nOld line.\n")
    tab = open_tab(c, path)
    os.chmod(path, stat.S_IREAD)
    try:
        edit(c, tab, "Old line.", "New line.")
        err = error_of(lambda: save(c, tab))
        check("a save to a read-only file fails with an error", err is not None, err or "")
        check("the tab keeps the new text", "New line." in text_of(c, tab))
        check("the file on disk keeps the old text", disk(path) == "# Read only\n\nOld line.\n")
        info = tab_info(c, tab) or {}
        check("the tab stays dirty", info.get("dirty") is True, str(info.get("dirty")))
    finally:
        os.chmod(path, stat.S_IREAD | stat.S_IWRITE)
    err = error_of(lambda: save(c, tab))
    check("after the user allows writes, the save works", err is None and "New line." in disk(path), err or "")
    check("and the tab is clean again", (tab_info(c, tab) or {}).get("dirty") is False)
    c.call("closeTab", {"tabId": tab})


def no_read_permission(c, work):
    if os.name == "nt":
        return
    path = os.path.join(work, "secret.md")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("# Secret\n")
    os.chmod(path, 0)
    try:
        err = error_of(lambda: c.call("open", {"paths": [path], "focus": True}))
        check("a file without read permission gives an error on open", err is not None, err or "opened")
    finally:
        os.chmod(path, stat.S_IREAD | stat.S_IWRITE)


def not_text(c, work):
    path = os.path.join(work, "binary.md")
    with open(path, "wb") as fh:
        fh.write(bytes([0, 159, 146, 150, 0, 1, 2, 3]) * 64)
    reply = c.raw("open", {"paths": [path], "focus": True})
    error = reply.get("error") or {}
    check("a file that is not text gives the code fileNotText on open", error.get("code") == "fileNotText", str(reply)[:200])
    check("and it opens no tab", tab_of(c, path) is None)


def long_path(c, work):
    if os.name != "nt":
        return
    folder = work
    while len(folder) < 280:
        folder = os.path.join(folder, "a-long-folder-name-for-the-test")
    os.makedirs("\\\\?\\" + folder, exist_ok=True)
    path = os.path.join(folder, "long.md")
    with open("\\\\?\\" + path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("# Long path\n\nOld line.\n")
    check("the test path is longer than 260 characters", len(path) > 260, str(len(path)))
    err = error_of(lambda: c.call("open", {"paths": [path], "focus": True}))
    check("a file with a long path opens", err is None, err or "")
    if err:
        return
    tab = tab_of(c, path)
    wait_text(c, tab, contains="Old line.")
    edit(c, tab, "Old line.", "Saved line.")
    err = error_of(lambda: save(c, tab))
    check("a file with a long path saves", err is None and "Saved line." in disk("\\\\?\\" + path), err or "")
    time.sleep(0.5)
    with open("\\\\?\\" + path, "a", encoding="utf-8", newline="\n") as fh:
        fh.write("Line from another program.\n")
    merged = wait_until(lambda: "Line from another program." in text_of(c, tab))
    check("a change on disk of a long path reaches the tab", merged)
    c.call("closeTab", {"tabId": tab})


def unreachable_share(c):
    if os.name != "nt":
        return
    t = time.perf_counter()
    err = error_of(lambda: c.call("open", {"paths": [r"\\zb-no-such-host.invalid\share\note.md"], "focus": True}))
    ms = (time.perf_counter() - t) * 1000.0
    check("an unreachable network share gives an error on open", err is not None, err or "opened")
    check("the error comes without a long hang (under 10 s)", ms < 10000, f"{ms:.0f} ms")


def delete_and_recreate(c, work):
    path = os.path.join(work, "comes-back.md")
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("# Comes back\n")
    tab = open_tab(c, path)
    os.remove(path)
    check("a deleted file shows deletedOnDisk", wait_until(lambda: (tab_info(c, tab) or {}).get("deletedOnDisk") is True))
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("# Comes back\n\nWith a new line.\n")
    check("when it comes back, deletedOnDisk clears", wait_until(lambda: (tab_info(c, tab) or {}).get("deletedOnDisk") is False))
    check("and the tab shows the new text", wait_until(lambda: "With a new line." in text_of(c, tab)))
    c.call("closeTab", {"tabId": tab})


def full_disk(c, folder):
    path = os.path.join(folder, "full.md")
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("# Full disk\n\nOld line.\n")
    filler = os.path.join(folder, "filler.bin")
    tab = open_tab(c, path)
    try:
        # Fill the file system. The write and the close both fail with "no space left".
        try:
            with open(filler, "wb") as fh:
                while True:
                    fh.write(b"\0" * 65536)
        except OSError:
            pass
        edit(c, tab, "Old line.", "New line. " + "x" * 200000)
        err = error_of(lambda: save(c, tab))
        check("a save on a full disk fails with an error", err is not None, (err or "saved")[:120])
        check("the tab keeps the new text", "New line." in text_of(c, tab))
        check("the file on disk keeps the old text", disk(path) == "# Full disk\n\nOld line.\n", repr(disk(path)[:40]))
    finally:
        os.remove(filler)
    err = error_of(lambda: save(c, tab))
    check("with space again, the save works", err is None and "New line." in disk(path), err or "")
    c.call("closeTab", {"tabId": tab})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--app", required=True)
    ap.add_argument("--full-dir", help="a folder on a small file system for the full-disk check")
    args = ap.parse_args()
    work = zbtest.work_folder("errors")
    first = os.path.join(work, "first.md")
    with open(first, "w", encoding="utf-8") as fh:
        fh.write("# First\n")
    with zbtest.app(INSTANCE, first, program=args.app, timeout=60) as (proc, c):
        wait_until(lambda: tab_of(c, first) is not None, 30)
        read_only_save(c, work)
        no_read_permission(c, work)
        not_text(c, work)
        long_path(c, work)
        unreachable_share(c)
        delete_and_recreate(c, work)
        if args.full_dir:
            full_disk(c, args.full_dir)
        check("the app still answers after all error paths", c.call("ping") is not None)
    print("FAILS:", fails)
    sys.exit(zbtest.exit_code())


if __name__ == "__main__":
    main()
