"""End-to-end test: an MCP client like Claude Code, then zblock mcp, then the Zettelblock app, then the editor.

Run from any folder: python tests/e2e.py
It uses the Rust debug builds in this repository (shell-tauri/target/debug, or the debug folder of CARGO_TARGET_DIR)
and its own instance (ZETTELBLOCK_INSTANCE=e2e).
Set ZBLOCK (the zblock binary) and ZETTELBLOCK_APP_DIR (the app folder) to test other builds.
The last step closes the instance through its control channel: the pipe on Windows, the socket on Linux and macOS.
It closes that instance at the end. It never touches the installed app.
"""
import json, os, subprocess, sys, time

# The shared parts of the app-level tests (the paths of the builds, PASS and FAIL lines, the control channel)
# live with those tests in shell-tauri/tests. This test keeps its own MCP client, because MCP is what it tests.
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "shell-tauri", "tests"))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

# ZBLOCK and ZETTELBLOCK_APP_DIR select other builds, for example a release build or the app on Linux or macOS.
APP_DIR = os.environ.get("ZETTELBLOCK_APP_DIR") or os.path.dirname(zbtest.app_path())
MDV = os.environ.get("ZBLOCK") or zbtest.zblock_path()
# A new work folder for this run, removed when the script ends (ZB_KEEP_WORK=1 keeps it).
WORK = zbtest.work_folder("e2e").replace("\\", "/")
DOC = WORK + "/collab.md"

lines = ["# Collab test", ""] + [f"Paragraph {i} of the shared note." for i in range(3, 81)]
with open(DOC, "w", encoding="utf-8", newline="") as f:
    f.write("\r\n".join(lines) + "\r\n")

# The app window opens without the keyboard focus and never takes it, so typing in another window cannot reach the
# test document (ZETTELBLOCK_NO_FOCUS=1). ZB_TEST_FOCUS=1 lets the window take the focus, for a run that needs it.
env = zbtest.app_env("e2e", dict(os.environ, ZETTELBLOCK_APP_DIR=APP_DIR))
p = subprocess.Popen([MDV, "mcp"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
nid = 0

def rpc(method, params=None, notify=False):
    global nid
    msg = {"jsonrpc": "2.0", "method": method}
    if params is not None: msg["params"] = params
    if not notify:
        nid += 1; msg["id"] = nid
    p.stdin.write((json.dumps(msg) + "\n").encode()); p.stdin.flush()
    if notify: return None
    return json.loads(p.stdout.readline())

def tool(name, **args):
    r = rpc("tools/call", {"name": name, "arguments": args})["result"]
    text = r["content"][0]["text"]
    if r.get("isError"): raise RuntimeError(f"{name}: {text}")
    return json.loads(text)

init = rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "e2e", "version": "1"}})
check("initialize", init["result"]["serverInfo"]["name"] == "zettelblock")
rpc("notifications/initialized", notify=True)
tools = [t["name"] for t in rpc("tools/list")["result"]["tools"]]
check("tools listed", len(tools) >= 17, str(len(tools)))

t0 = time.time()
opened = tool("open_files", paths=[os.path.normpath(DOC)])  # backslashes on Windows only
check("open_files launches app", len(opened["tabs"]) == 1, f"{time.time()-t0:.1f}s")
tab = opened["tabs"][0]["tabId"]

tool("set_selection", tabId=tab, anchor={"line": 40, "column": 5})
sel = tool("get_selection", tabId=tab)
check("cursor at 40:5", sel["head"]["line"] == 40 and sel["head"]["column"] == 5, json.dumps(sel["head"]))

# Agent writes the file on disk: three new lines at the top (LF, like many tools).
with open(DOC, "r", encoding="utf-8", newline="") as f: disk = f.read()
disk = disk.replace("# Collab test\r\n", "# Collab test\r\nAgent line A\r\nAgent line B\r\nAgent line C\r\n", 1)
with open(DOC, "w", encoding="utf-8", newline="") as f: f.write(disk)
time.sleep(0.8)

doc = tool("read_document", tabId=tab)
check("disk change reached editor", "Agent line B" in doc["text"])
check("cursor followed its text (43:5)", doc["selection"]["head"]["line"] == 43 and doc["selection"]["head"]["column"] == 5, json.dumps(doc["selection"]["head"]))
check("not dirty after external change", doc["dirty"] is False)

# Agent edits through the editor, and autosave writes them with CRLF kept.
r = tool("replace_text", tabId=tab, oldText="Paragraph 70 of the shared note.", newText="Paragraph 70 was edited by the MCP tool.")
check("replace_text", r.get("replacements") == 1, json.dumps(r))
time.sleep(0.8)
with open(DOC, "rb") as f: raw = f.read()
check("autosave wrote edit", b"edited by the MCP tool" in raw)
crlf, lf = raw.count(b"\r\n"), raw.count(b"\n")
check("CRLF kept", crlf == lf, f"{crlf} CRLF / {lf} LF")
check("no BOM added", not raw.startswith(b"\xef\xbb\xbf"))

outline = tool("get_outline", tabId=tab)
check("outline", outline["headings"][0]["text"] == "Collab test", json.dumps(outline["headings"][:1]))
w = tool("set_content_width", width=900)
check("set_content_width", w.get("width") == 900, json.dumps(w))
tabs = tool("list_tabs")
check("list_tabs", any(t["tabId"] == tab for t in tabs["tabs"]))

# CLI path: a second file via the plain command line joins the same window.
DOC2 = WORK + "/second.md"
with open(DOC2, "w", encoding="utf-8", newline="") as f: f.write("# Second\n\nOpened by the CLI.\n")
out = subprocess.run([MDV, "open", DOC2, "--json"], capture_output=True, env=env)
check("zblock open (CLI)", out.returncode == 0, out.stderr.decode().strip())
tabs = tool("list_tabs")
check("one window, two tabs", len([t for t in tabs["tabs"] if t["path"]]) >= 2, str(len(tabs["tabs"])))

tool("set_content_width", width=750)
p.stdin.close(); p.wait(5)

# Close the e2e instance: ask its control channel (the named pipe on Windows, the Unix socket on Linux and macOS)
# for the process id, then end the process: taskkill on Windows (a normal close), SIGTERM elsewhere.
# SIGTERM skips the save-on-exit flow. That is safe here: the instance has no unsaved work now.
try:
    control = zbtest.Client("e2e", 10)
    try:
        pid = control.call("ping")["pid"]
    finally:
        control.close()
    if os.name == "nt":
        subprocess.run(["taskkill", "/PID", str(pid)], capture_output=True)
    else:
        import signal
        os.kill(pid, signal.SIGTERM)
except (OSError, RuntimeError) as ex:
    print("could not close the e2e instance:", ex)

print("FAILS:", fails)
sys.exit(zbtest.exit_code())
