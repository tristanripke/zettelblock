"""An agent's new sheet waits in the background, so the agent fills it by its tab id (ARCHITECTURE.md 8
and 14.4). Debug build, on the test desktop.

1. MCP: new_tab, then set_text with the tabId of its result.
2. zblock: new, then set-text with the tab id that it prints.
Each time the user's tab stays the active tab, its text stays the same byte for byte in the editor and in
its file, and the new sheet has the agent's text.
3. A whole-text replace that names no tab is refused with the code tabRequired, through zblock, MCP and
   the control method itself, and every open document stays the same byte for byte.

    npm run build (in web), then cargo build -p zettelblock-app -p zblock
    python shell-tauri/tests/agent_new_tab.py
"""
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(__file__))
import zbtest  # noqa: E402
from zbtest import check, fails  # noqa: E402

ZBLOCK = zbtest.zblock_path()
INSTANCE = zbtest.unique_instance("newtab")
ENV = zbtest.app_env(INSTANCE)
USER_TEXT = "# The user's notes\n\nA line that stays as it is.\n"


def zb(*args, stdin=None):
    r = subprocess.run([ZBLOCK, *args], env=ENV, input=stdin, capture_output=True, text=True, encoding="utf-8", timeout=60)
    return r.returncode, r.stdout, r.stderr.strip()


def tabs():
    return json.loads(zb("tabs", "--json")[1])


class Mcp:
    """One session of `zblock mcp`, as an agent holds it: each call waits for its answer."""

    def __init__(self):
        self.proc = subprocess.Popen([ZBLOCK, "mcp"], env=ENV, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.DEVNULL, text=True, encoding="utf-8")
        self.next_id = 1
        self.send("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "agent_new_tab.py", "version": "1"}})
        self.proc.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n")

    def send(self, method, params):
        self.next_id += 1
        self.proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params}) + "\n")
        self.proc.stdin.flush()
        return json.loads(self.proc.stdout.readline())["result"]

    def tool(self, name, arguments):
        """The tool's result as JSON, or its error text."""
        result = self.send("tools/call", {"name": name, "arguments": arguments})
        text = result["content"][0]["text"]
        return text if result.get("isError") else json.loads(text)

    def close(self):
        self.proc.stdin.close()
        self.proc.wait(30)


def user_unchanged(name, user, user_tab):
    """The user's tab is still the active one, and its text is the same in the editor and on disk. The
    save writes the editor's text, so a replaced text would reach the file without a wait."""
    check(f"{name}: the user's tab stays the active tab", tabs()["activeTabId"] == user_tab)
    code, out, err = zb("read", user)
    check(f"{name}: the user's text is the same in the editor", code == 0 and out == USER_TEXT, err or out[:80])
    zb("save", user)
    with open(user, "rb") as f:
        on_disk = f.read()
    check(f"{name}: the user's file is the same byte for byte", on_disk == USER_TEXT.encode(), str(on_disk[:80]))


work = zbtest.work_folder("agent-new-tab")
user = os.path.join(work, "user.md")
with open(user, "w", encoding="utf-8", newline="") as f:
    f.write(USER_TEXT)

with zbtest.app(INSTANCE, user, timeout=90) as (proc, c):
    listing = tabs()
    user_tab = listing["activeTabId"]
    check("the user's file is the active tab", any(t["tabId"] == user_tab and os.path.samefile(t["path"], user) for t in listing["tabs"]), str(listing)[:160])

    # 1. MCP.
    mcp = Mcp()
    made = mcp.tool("new_tab", {})
    sheet = made["tab"]["tabId"] if isinstance(made, dict) else None
    check("MCP new_tab names the new tab", sheet is not None and sheet != user_tab, str(made)[:160])
    filled = mcp.tool("set_text", {"tabId": sheet, "text": "Text of the agent, through MCP.\n"})
    check("MCP set_text with that tabId", isinstance(filled, dict) and "focusedTab" not in filled, str(filled)[:160])
    mcp.close()
    code, out, err = zb("read", sheet)
    check("MCP: the new sheet has the agent's text", out == "Text of the agent, through MCP.\n", err or out[:80])
    user_unchanged("MCP", user, user_tab)

    # 2. zblock.
    code, out, err = zb("new")
    check("zblock new prints the new tab", code == 0 and out.startswith("new "), err or out)
    sheet = out.split()[1]
    code, _, err = zb("set-text", sheet, stdin="Text of the agent, through zblock.\n")
    check("zblock set-text with that id", code == 0 and "used the focused tab" not in err, err)
    code, out, err = zb("read", sheet)
    check("zblock: the new sheet has the agent's text", out == "Text of the agent, through zblock.\n", err or out[:80])
    user_unchanged("zblock", user, user_tab)

    # 3. No tab named.
    sheets = {t["tabId"]: zb("read", t["tabId"])[1] for t in tabs()["tabs"] if t["tabId"] != user_tab}
    refusal = f"Name the tab whose whole text to replace, by its tab id or file path (the focused tab is {user_tab}, user.md)."
    code, _, err = zb("set-text", stdin="Replaced.\n")
    check("zblock set-text with no tab is refused", code != 0 and refusal in err, f"{code} {err}")
    mcp = Mcp()
    refused = mcp.send("tools/call", {"name": "set_text", "arguments": {"text": "Replaced.\n"}})
    mcp.close()
    check("MCP set_text with no tab is refused with its code", refused.get("isError") is True
          and refused.get("structuredContent", {}).get("error", {}).get("code") == "tabRequired"
          and refused["content"][0]["text"] == refusal, str(refused)[:200])
    try:
        c.call("editor", {"op": "setText", "args": {"text": "Replaced.\n"}})
        direct = None
    except RuntimeError as e:
        direct = str(e)
    check("the control method refuses it too, for a client that names no tab", direct is not None and refusal in direct, str(direct))
    user_unchanged("no tab named", user, user_tab)
    check("no tab named: the agent's sheets stay the same", all(zb("read", t)[1] == text for t, text in sheets.items()), str(list(sheets)))

print("FAILS:", fails)
sys.exit(1 if fails else 0)
