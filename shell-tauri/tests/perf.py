"""Performance of the Shell with a 1 MB file (ARCHITECTURE.md 18.10).

Runs one app with its own instance (ZETTELBLOCK_INSTANCE=perf) and measures,
over the control channel:

- start: from the process start with a 1 MB markdown file until the editor
  holds the whole text.
- open: a second 1 MB file in the running app, until the editor holds it.
- read, replace (one line), setText (the whole text, one character changed),
  and save (flush and save after an edit) of the 1 MB file.
- the merge delay: from an append to the file on disk by another program until
  the editor shows it (the file has no unsaved changes).
- memory: the working set (Windows) or RSS (Linux) of the app process and of all
  its child processes (the web view). macOS reports only the Shell RSS because
  WebKit XPC processes are not descendants.

It prints a table and writes the numbers as JSON.

The exit code is 1 when the merge delay misses the target of 18.10 (300 ms median,
500 ms p95), else 0.

Usage: python perf.py --app <program> [--runs N] [--json out.json] [--log app-output.txt]
"""
import argparse, json, os, statistics, subprocess, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import zbtest  # noqa: E402
from zbtest import page_eval, process_tree_memory, stop, tab_of, wait_text  # noqa: E402, F401

# The instance of this test. A script that imports this module may set it before it makes a Client.
INSTANCE = "perf"

# The merge target (ARCHITECTURE.md 18.10). The script exits with 1 when the app misses it.
MERGE_MEDIAN_MS = 300
MERGE_P95_MS = 500


class Client(zbtest.Client):
    """The control channel of the instance in INSTANCE at the time of the call."""

    def __init__(self, timeout=30.0):
        super().__init__(INSTANCE, timeout)


def make_markdown(path, size=1_000_000):
    """A 1 MB markdown file with headings, paragraphs, lists, code, tables, and links."""
    parts, n, total = [], 0, 0
    while total < size:
        n += 1
        block = (
            f"## Section {n}\n\n"
            f"This is paragraph {n} with **bold**, *italic*, `code`, and a [link](https://example.com/{n}). "
            "Zettelblock shows it with a live preview while an agent edits the file.\n\n"
            f"- item {n}.1 with some text\n- item {n}.2 with more text\n  - nested item\n\n"
            "```python\n" f"def f{n}(x):\n    return x * {n}\n" "```\n\n"
            "| Name | Value | Note |\n|------|------:|------|\n"
            f"| a{n} | {n} | first |\n| b{n} | {n * 2} | second |\n\n"
        )
        parts.append(block)
        total += len(block.encode())
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("# Performance test\n\n" + "".join(parts))
    return os.path.getsize(path)


def timed(fn):
    t = time.perf_counter()
    result = fn()
    return (time.perf_counter() - t) * 1000.0, result


def has_page_hook(c):
    """Installs the merge hook (debug builds only): window.__zbMerged gets the wall time in
    ms when Doc.external of the active tab returns. False when the app has no debug call."""
    script = ("(() => { const d = window.zettelblock.active(); if (!d) return 0; const orig = d.external.bind(d);"
              " d.external = (t) => { const r = orig(t); window.__zbMerged = Date.now(); return r; }; return 1; })()")
    try:
        return page_eval(c, script) == 1
    except RuntimeError:
        return False


def median(values):
    return round(statistics.median(values), 1)


def p95(values):
    s = sorted(values)
    return round(s[min(len(s) - 1, int(round(0.95 * (len(s) - 1))))], 1)


def memory_report(own, total, platform):
    """Mac WebKit XPC processes are not descendants, so their memory is not in the sum."""
    return {
        "memoryShellMB": round(own / 1048576, 1),
        "memoryTotalMB": None if platform == "darwin" else round(total / 1048576, 1),
        "memoryAccounting": "Shell only. WebKit XPC memory is not included" if platform == "darwin" else "Shell and descendant processes",
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--app", required=True, help="the Zettelblock program")
    ap.add_argument("--runs", type=int, default=10)
    ap.add_argument("--json", help="write the numbers to this file")
    ap.add_argument("--log", help="write the output of the app to this file")
    args = ap.parse_args()

    work = zbtest.work_folder("perf")
    big = os.path.join(work, "big.md")
    size = make_markdown(big)
    with open(big, encoding="utf-8") as fh:
        big_len = len(fh.read())
    second = os.path.join(work, "second.md")
    make_markdown(second)
    env = dict(os.environ, ZETTELBLOCK_INSTANCE=INSTANCE)
    r = {"app": os.path.basename(args.app), "fileBytes": size, "runs": args.runs}

    # Start with the 1 MB file, until the editor holds the whole text.
    t0 = time.perf_counter()
    out = open(args.log, "wb") if args.log else subprocess.DEVNULL
    proc = subprocess.Popen([args.app, big], env=dict(env, RUST_BACKTRACE="1"), stdout=out, stderr=out, **zbtest.launch_options())
    c = Client(timeout=60)
    tab = None
    while tab is None:
        tab = tab_of(c, big)
        if tab is None:
            time.sleep(0.02)
    wait_text(c, tab, want_len=big_len)
    r["startMs"] = round((time.perf_counter() - t0) * 1000.0, 1)
    pid = c.call("ping")["pid"]
    time.sleep(2)
    own, total = process_tree_memory(pid)
    r.update(memory_report(own, total, sys.platform))

    # Open a second 1 MB file in the running app.
    t1 = time.perf_counter()
    opened = c.call("open", {"paths": [second], "focus": True})
    tab2 = opened["tabs"][0]["tabId"]
    wait_text(c, tab2, want_len=big_len)
    r["openMs"] = round((time.perf_counter() - t1) * 1000.0, 1)
    c.call("closeTab", {"tabId": tab2})
    c.call("focusTab", {"tabId": tab})

    reads, replaces, sets, saves, merges = [], [], [], [], []
    for i in range(args.runs):
        ms, _ = timed(lambda: c.call("editor", {"tabId": tab, "op": "read"}))
        reads.append(ms)
        old, new = ("## Section 7\n", "## Section 7.\n") if i % 2 == 0 else ("## Section 7.\n", "## Section 7\n")
        ms, _ = timed(lambda: c.call("editor", {"tabId": tab, "op": "replace", "args": {"oldText": old, "newText": new}}))
        replaces.append(ms)
        ms, _ = timed(lambda: (c.call("editor", {"tabId": tab, "op": "flush"}), c.call("save", {"tabId": tab})))
        saves.append(ms)
    text = c.call("editor", {"tabId": tab, "op": "read"})["text"]
    for i in range(max(3, args.runs // 2)):
        changed = text.replace("# Performance test", f"# Performance test {i}", 1)
        ms, _ = timed(lambda: c.call("editor", {"tabId": tab, "op": "setText", "args": {"text": changed}}))
        sets.append(ms)
    c.call("editor", {"tabId": tab, "op": "flush"})
    c.call("save", {"tabId": tab})
    time.sleep(1.0)

    # The merge delay: another program appends to the file, and the tab has no unsaved changes.
    # A debug build takes the "debug" call: a hook in the page records when Doc.external
    # has merged the disk text, so the measure polls a small value. A read of the whole
    # 1 MB text on each poll would add its own time (seconds) to the result.
    hook = has_page_hook(c)
    r["mergeMethod"] = "page hook" if hook else "read polling (no debug call; includes the 1 MB reads)"
    for i in range(args.runs):
        marker = f"\nmerge marker {i} {time.time()}\n"
        if hook:
            page_eval(c, "window.__zbMerged = null; 1")
        start_wall = int(time.time() * 1000)
        t = time.perf_counter()
        with open(big, "a", encoding="utf-8", newline="\n") as fh:
            fh.write(marker)
        if hook:
            done = None
            while done is None and time.perf_counter() - t < 30:
                time.sleep(0.01)
                done = page_eval(c, "window.__zbMerged")
            if done is None:
                raise RuntimeError("the page did not merge the disk change in 30 s")
            merges.append(float(done - start_wall))
        else:
            wait_text(c, tab, contains=marker.strip(), step=0.005)
            merges.append((time.perf_counter() - t) * 1000.0)
        time.sleep(0.4)

    for name, values in (("readMs", reads), ("replaceMs", replaces), ("setTextMs", sets), ("saveMs", saves), ("mergeMs", merges)):
        r[name] = {"median": median(values), "p95": p95(values)}
    stop(c, proc)

    print(f"{r['app']}: 1 MB file ({size} bytes), {args.runs} runs")
    print(f"  start with the file   {r['startMs']} ms")
    print(f"  open a second file    {r['openMs']} ms")
    for key, label in (("readMs", "read"), ("replaceMs", "replace one line"), ("setTextMs", "setText"), ("saveMs", "flush and save"), ("mergeMs", "merge delay")):
        print(f"  {label:<21} {r[key]['median']} ms median, {r[key]['p95']} ms p95")
    total = f", {r['memoryTotalMB']} MB with descendants" if r["memoryTotalMB"] is not None else ""
    print(f"  memory                {r['memoryShellMB']} MB shell{total}")
    print(f"  memory accounting     {r['memoryAccounting']}")
    print(f"  merge measured by     {r['mergeMethod']}")
    # The target of ARCHITECTURE.md 18.10: a change on disk in a 1 MB file shows within
    # 300 ms (median) and 500 ms (95th percentile).
    merge = r["mergeMs"]
    r["mergeTargetMet"] = merge["median"] <= MERGE_MEDIAN_MS and merge["p95"] <= MERGE_P95_MS
    if args.json:
        with open(args.json, "w", encoding="utf-8") as fh:
            json.dump(r, fh, indent=2)
    if not r["mergeTargetMet"]:
        print(f"FAIL the merge delay misses the target: {merge['median']} ms median (at most {MERGE_MEDIAN_MS}), "
              f"{merge['p95']} ms p95 (at most {MERGE_P95_MS})")
        sys.exit(1)
    print(f"PASS the merge delay meets the target ({MERGE_MEDIAN_MS} ms median, {MERGE_P95_MS} ms p95)")


if __name__ == "__main__":
    main()
