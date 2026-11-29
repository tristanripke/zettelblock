"""Live check of the third-party licenses view in Settings, About (debug build). THIRD_PARTY_NOTICES.md is
about 400 KB. The script copies the file of the repository next to the debug app, as a bundle
puts it, and measures in the real page: the time to open the view, scrolling, a redraw of Settings, the
Settings search, and the memory of the app.

    npm run build (in web), then cargo build -p zettelblock-app
    python shell-tauri/tests/notices_page.py
"""
import json
import os
import shutil
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

APP = zbtest.app_path()
NOTICES = os.path.join(zbtest.REPO, "THIRD_PARTY_NOTICES.md")
INSTANCE = zbtest.unique_instance("notices")


def memory_bound():
    """The most the app and its web view may grow with the notices open, in MB. It depends on the
    desktop the app runs on. The same build grew 51.4 MB on the person's desktop and 70.2 and
    72.3 MB on the tests' own desktop (desktop.py), and a later build 62.5 to 68.8 MB there: on a
    desktop that nobody sees, the web view spends more memory on this page. So 60 MB holds on the
    person's desktop and 80 MB on the tests' own desktop."""
    if os.name == "nt":
        import desktop
        if desktop.current() == desktop.NAME:
            return 80
    return 60


shutil.copyfile(NOTICES, os.path.join(os.path.dirname(APP), "THIRD_PARTY_NOTICES.md"))
work = zbtest.work_folder("notices")
path = os.path.join(work, "a.md")
with open(path, "w", encoding="utf-8") as f:
    f.write("# a\n")

# One async measurement in the page. eval cannot wait, so the result goes to a window variable.
MEASURE = r"""
(async () => {
  const frame = () => new Promise((r) => requestAnimationFrame(() => r(performance.now())));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const zb = window.zettelblock;
  const out = {};
  const redraw = async () => {
    const t = performance.now();
    await zb.shellCall('updateSettings', { language: 'system' });
    await wait(30);
    await frame();
    return performance.now() - t;
  };
  const search = async () => {
    const field = document.querySelector('.zb-settings-search-input');
    const t = performance.now();
    field.value = 'spell';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await frame();
    await frame();
    const took = performance.now() - t;
    field.value = '';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(80);
    return took;
  };
  if (PHASE === 'base') {
    await zb.settings.open('about');
    await wait(300);
    out.baseRedraw = await redraw();
    out.baseSearch = await search();
    out.heapBefore = performance.memory ? performance.memory.usedJSHeapSize : 0;
    window.__zbNotices = JSON.stringify(out);
    return;
  }
  const t0 = performance.now();
  document.querySelector('[data-fk="notices"]').click();
  let view = null;
  for (let i = 0; i < 400 && !(view && view.querySelector('.md')); i++) {
    await frame();
    view = document.querySelector('.zb-settings-notices-text');
  }
  await frame();
  out.open = performance.now() - t0;
  out.chars = view ? view.textContent.length : 0;
  const scroll = async (step, steps) => {
    const gaps = [];
    let last = await frame();
    for (let i = 1; i <= steps; i++) {
      view.scrollTop = step(i);
      const now = await frame();
      gaps.push(now - last);
      last = now;
    }
    gaps.sort((a, b) => a - b);
    return gaps[Math.floor(gaps.length * 0.95)];
  };
  out.idle = await scroll(() => view.scrollTop, 30);
  view.scrollTop = 0;
  out.wheel = await scroll((i) => i * 100, 60);
  out.jumps = await scroll((i) => (view.scrollHeight * i) / 30, 30);
  out.redraw = await redraw();
  out.search = await search();
  out.heapAfter = performance.memory ? performance.memory.usedJSHeapSize : 0;
  window.__zbNotices = JSON.stringify(out);
})().catch((e) => (window.__zbNotices = JSON.stringify({ error: String(e) })));
0
"""

with zbtest.app(INSTANCE, path, program=APP, timeout=90) as (proc, c):
    for _ in range(600):
        if zbtest.tab_of(c, path):
            break
        time.sleep(0.1)
    time.sleep(1.5)

    def measure(phase):
        zbtest.page_eval(c, "window.__zbNotices = undefined; 0")
        zbtest.page_eval(c, MEASURE.replace("PHASE", json.dumps(phase)))
        for _ in range(600):
            result = zbtest.page_eval(c, "window.__zbNotices === undefined ? null : window.__zbNotices")
            if result is not None:
                return json.loads(result)
            time.sleep(0.1)
        return {"error": "no result"}

    # Settings, About is open for both readings, so the difference is the notices alone.
    r = measure("base")
    time.sleep(1.5)
    # Descendant memory includes WebView2, but not macOS WebKit XPC processes.
    memory_before = zbtest.process_tree_memory(proc.pid)[1]
    r.update(measure("notices"))
    time.sleep(1.5)
    memory_after = zbtest.process_tree_memory(proc.pid)[1]
    print("NUMBERS", json.dumps({k: (round(v) if isinstance(v, float) else v) for k, v in r.items()}), flush=True)
    check("the measurement ran", "error" not in r, r.get("error", ""))
    if "error" not in r:
        check("the whole file shows", r["chars"] > 350_000, str(r["chars"]))
        check("the notices open in under 400 ms", r["open"] < 400, f"{r['open']:.0f} ms")
        check("wheel scrolling stays near an idle frame", r["wheel"] < r["idle"] + 20, f"{r['wheel']:.0f} ms, idle {r['idle']:.0f} ms, jumps {r['jumps']:.0f} ms")
        check("a redraw with the notices open costs at most 120 ms more", r["redraw"] < r["baseRedraw"] + 120, f"{r['redraw']:.0f} ms, without {r['baseRedraw']:.0f} ms")
        check("the Settings search costs at most 60 ms more", r["search"] < r["baseSearch"] + 60, f"{r['search']:.0f} ms, without {r['baseSearch']:.0f} ms")
    grew = (memory_after - memory_before) / 1024 / 1024 if memory_before and memory_after else None
    bound = memory_bound()
    if sys.platform == "darwin":
        zbtest.skip("complete notices-view memory bound", "WebKit XPC processes are outside the descendant tree")
    else:
        check(f"the app and its WebView grow by less than {bound} MB with the notices open", grew is not None and grew < bound,
              f"{grew:.1f} MB" if grew is not None else "no reading")

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
