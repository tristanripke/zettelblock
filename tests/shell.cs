#:project client/Zettelblock.TestClient.csproj
using System.Diagnostics;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json.Nodes;
using Zettelblock.Protocol;

// End-to-end test of the Zettelblock Shell (the Rust app) under ZETTELBLOCK_INSTANCE=dev, through the control pipe and zblock.
// Usage: dotnet run shell.cs [-- <appDir> <cliDir> <workDir>]
// The defaults are the Rust debug builds (shell-tauri/target/debug: Zettelblock.exe, zblock.exe) and a folder in %TEMP%.
// The test starts its own dev instance and closes it at the end. It never touches the installed app.
Environment.SetEnvironmentVariable("ZETTELBLOCK_INSTANCE", "dev");
// The app window opens without the keyboard focus and never takes it, so typing in another window cannot reach the
// test documents. Child processes (the app, zblock and the app it starts) inherit it. ZB_TEST_FOCUS=1 lets the window
// take the focus, for a run that needs it. Such a run also clears a ZETTELBLOCK_NO_FOCUS of the calling shell, so the
// window can really take the focus, and the maximize below fails when it cannot.
var noFocus = Environment.GetEnvironmentVariable("ZB_TEST_FOCUS") != "1";
// On Windows a run without ZB_TEST_FOCUS=1 starts its app only on the test desktop (zb-tests), where no window can
// take the person's foreground: shell-tauri/tests/foreground_check.py and run_all.py run the test there. On any other
// desktop, or when the name cannot be read, it starts nothing.
if (OperatingSystem.IsWindows() && noFocus && Desktop.Current() is var desktop && desktop != "zb-tests")
{
    Console.Error.WriteLine($"shell.cs starts its app only on the test desktop zb-tests, not on \"{desktop}\". Run it through "
        + "shell-tauri/tests/foreground_check.py or run_all.py. Set ZB_TEST_FOCUS=1 only for a run that needs your desktop.");
    return 2;
}
Environment.SetEnvironmentVariable("ZETTELBLOCK_NO_FOCUS", noFocus ? "1" : null);
// The agent skill goes to a temp home, never to the real ~/.claude (8.1). Child processes inherit it.
var agentHome = Path.Combine(Path.GetTempPath(), "zettelblock-tests", "agent-home");
if (Directory.Exists(agentHome)) Directory.Delete(agentHome, true);
Directory.CreateDirectory(Path.Combine(agentHome, ".claude"));
Environment.SetEnvironmentVariable("ZETTELBLOCK_AGENT_HOME", agentHome);
var repo = Path.GetFullPath(Path.Combine(Here(), ".."));
var appDir = args.Length > 0 ? args[0] : Path.Combine(repo, "shell-tauri", "target", "debug");
var cliDir = args.Length > 1 ? args[1] : appDir;
var work = Path.GetFullPath(args.Length > 2 ? args[2] : Path.Combine(Path.GetTempPath(), "zettelblock-tests", "shell"));
var exe = Path.Combine(appDir, "Zettelblock.exe");
var failures = 0;
var pids = new List<int>();

void Check(bool ok, string what)
{
    Console.WriteLine((ok ? "PASS " : "FAIL ") + what);
    if (!ok) failures++;
}

Check(ControlPipe.Name == $"Zettelblock.Control.{Environment.UserName}.dev", "pipe name has the instance: " + ControlPipe.Name);
Check(ControlPipe.DataFolderName == "Zettelblock-dev", "data folder name has the instance");

// A clean dev work folder. It and the agent home go when the test ends, also after a failure
// (ZB_KEEP_WORK=1 keeps them).
if (Directory.Exists(work)) Directory.Delete(work, true);
Directory.CreateDirectory(work);
WorkFolders.RemoveAtExit(work, agentHome);
string W(params string[] parts) => Path.Combine([work, .. parts]);
var settingsFile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Zettelblock-dev", "settings.json");
if (File.Exists(settingsFile)) File.Delete(settingsFile);

Directory.CreateDirectory(W("keep"));
var keepFile = W("keep", "keep.md");
File.WriteAllText(keepFile, "# Keep\n");

Process StartApp()
{
    var psi = new ProcessStartInfo(exe) { UseShellExecute = false };
    psi.Environment["ZETTELBLOCK_INSTANCE"] = "dev";
    psi.ArgumentList.Add(keepFile);
    var p = Process.Start(psi)!;
    pids.Add(p.Id);
    Console.WriteLine("started dev PID " + p.Id);
    return p;
}

async Task<ControlClient> ConnectAsync()
{
    for (var i = 0; i < 60; i++)
    {
        var c = await ControlClient.TryConnectAsync(TimeSpan.FromMilliseconds(250));
        if (c is not null) return c;
    }
    throw new Exception("no pipe");
}

ControlClient cl = null!;
async Task<JsonNode> Call(string method, JsonObject? p = null) => (await cl.CallAsync(method, p))!;
async Task<string?> Err(string method, JsonObject? p = null)
{
    try { await cl.CallAsync(method, p); return null; }
    catch (ControlException ex) { return ex.Message; }
}
// Waits until the editor of the tab answers, or the active tab's without a tab id.
async Task WaitEditor(string? tabId = null)
{
    for (var i = 0; i < 100; i++)
    {
        var p = new JsonObject { ["op"] = "read" };
        if (tabId is not null) p["tabId"] = tabId;
        try { await cl.CallAsync(Methods.Editor, p); return; }
        catch (ControlException) { await Task.Delay(100); }
    }
    throw new Exception("editor not ready");
}
async Task<JsonArray> Tabs() => (JsonArray)(await Call(Methods.ListTabs))["tabs"]!;
async Task<JsonObject?> TabByPath(string path) =>
    (await Tabs()).OfType<JsonObject>().FirstOrDefault(t => string.Equals(t["path"]?.ToString(), path, StringComparison.OrdinalIgnoreCase));
async Task Post(JsonObject message) => await Call("debug", new JsonObject { ["action"] = "postFromEditor", ["message"] = message });
async Task<double> Zoom() => (await Call(Methods.GetSettings))["zoom"]!.GetValue<double>();
async Task Until(Func<Task<bool>> cond, int ms = 3000)
{
    var end = DateTime.UtcNow.AddMilliseconds(ms);
    while (DateTime.UtcNow < end) { if (await cond()) return; await Task.Delay(50); }
}

var app = StartApp();
cl = await ConnectAsync();
var ping = await Call(Methods.Ping);
Check(ping["pid"]!.GetValue<int>() == app.Id, "the dev pipe answers from the dev process");
// The app answers as the Tauri shell.
var shellKind = ping["shell"]?.ToString();
Check(shellKind == "tauri", "the dev pipe answers from the Tauri shell: " + shellKind);
await WaitEditor();

// Keyboard shortcuts need their Agent permission, which is off by default (8.2). Check that, then
// turn it on as the user would, so the keymap checks below can change shortcuts through the pipe.
{
    Check((await Call(Methods.GetSettings))[AgentPermissions.SettingsKey]?["keymap"]?.GetValue<bool>() == false, "the keyboard shortcut permission is off by default");
    string? code = null, message = null;
    try { await cl.CallAsync(Methods.UpdateSettings, new JsonObject { ["keymap"] = new JsonObject { ["find"] = "ctrl+f" } }); }
    catch (ControlException ex) { code = ex.Code; message = ex.Message; }
    Check(code == AgentPermissions.ErrorCode && message == AgentPermissions.KeymapMessage, "an agent cannot change shortcuts while it is off: " + message);
    var keysOff = CliFull("set", "keymap.agentHistory", "ctrl+alt+h");
    Check(keysOff.Exit == AgentPermissions.ExitCode && keysOff.Err.Trim() == "zblock: " + AgentPermissions.KeymapMessage, "zblock set keymap.* exits with 3 and the text for the user");
    await SetPermissionsFromPage(new JsonObject { ["keymap"] = true });
}

// ---- getSettings ----
var s = await Call(Methods.GetSettings);
string[] keys = ["mode", "name", "colors", "zoom", "spellcheck", "contentWidth", "keymap", "newSheet", "showLogo", "flashSeconds"];
Check(keys.All(k => ((JsonObject)s).ContainsKey(k)), "getSettings has all fields: " + s.ToJsonString());
Check(s["name"]!.ToString() == "blatt" && s["zoom"]!.GetValue<double>() == 1.0 && s["spellcheck"]!["enabled"]!.GetValue<bool>() && s["showLogo"]!.GetValue<bool>(), "first start defaults: blatt, 100 %, spell check on, logo on");
Check(((JsonObject)s["colors"]!).Count == 7 && ((JsonObject)s["colors"]!).All(kv => kv.Value is null) && ((JsonObject)s["colors"]!).ContainsKey("flash"), "colors: seven keys (with flash), all null");

// ---- palette from the Editor is stored ----
await Until(async () => { await Task.Yield(); try { return File.Exists(settingsFile) && JsonNode.Parse(File.ReadAllText(settingsFile))?["palette"]?["themes"] is JsonArray; } catch (Exception) { return false; } }, 6000);
var stored = File.Exists(settingsFile) ? JsonNode.Parse(File.ReadAllText(settingsFile)) : null;
var themes = stored?["palette"]?["themes"] as JsonArray;
Check(themes?.Count == 4 && themes[1]!["name"]!.ToString() == "papier", "the palette from the Editor is stored in settings.json: " + (themes?.Count ?? 0) + " themes");
Check((stored?["palette"]?["colors"] as JsonArray)?.Count == 9, "the palette has nine colors");

// ---- setTheme ----
var t1 = await Call(Methods.SetTheme, new JsonObject { ["name"] = "papier" });
Check(t1["name"]!.ToString() == "papier" && t1["mode"]!.ToString() == "system", "setTheme with name only keeps the mode");
var t2 = await Call(Methods.SetTheme, new JsonObject { ["mode"] = "dark", ["name"] = "moos" });
Check(t2["name"]!.ToString() == "moos" && t2["mode"]!.ToString() == "dark", "setTheme with mode and name");
var t3 = await Call(Methods.SetTheme, new JsonObject { ["mode"] = "light" });
Check(t3["name"]!.ToString() == "moos" && t3["mode"]!.ToString() == "light", "setTheme with mode only keeps the name");
Check(await Err(Methods.SetTheme, new JsonObject { ["name"] = "neon" }) is { } e1 && e1.Contains("blatt"), "setTheme with an unknown name is an error");
Check(await Err(Methods.SetTheme, new JsonObject()) is not null, "setTheme with no field is an error");

// ---- updateSettings, each field ----
var u = await Call(Methods.UpdateSettings, new JsonObject { ["colors"] = new JsonObject { ["links"] = "blue", ["code"] = "red" } });
Check(u["colors"]!["links"]!.ToString() == "blue" && u["colors"]!["code"]!.ToString() == "red" && u["colors"]!["bold"] is null, "updateSettings colors");
u = await Call(Methods.UpdateSettings, new JsonObject { ["colors"] = new JsonObject { ["links"] = null } });
Check(u["colors"]!["links"] is null && u["colors"]!["code"]!.ToString() == "red", "updateSettings colors: null goes back to the theme, other keys stay");
Check(await Err(Methods.UpdateSettings, new JsonObject { ["colors"] = new JsonObject { ["links"] = "neon" } }) is not null, "unknown color is an error");
Check(await Err(Methods.UpdateSettings, new JsonObject { ["colors"] = new JsonObject { ["quotes"] = "blue" } }) is not null, "unknown color element is an error");
u = await Call(Methods.UpdateSettings, new JsonObject { ["spellcheck"] = false });
Check(u["spellcheck"]!["enabled"]!.GetValue<bool>() == false, "updateSettings spellcheck false (the old boolean form) turns it off");
u = await Call(Methods.UpdateSettings, new JsonObject { ["spellcheck"] = new JsonObject { ["enabled"] = true } });
Check(u["spellcheck"]!["enabled"]!.GetValue<bool>(), "updateSettings spellcheck.enabled");
u = await Call(Methods.UpdateSettings, new JsonObject { ["contentWidth"] = 640 });
Check(u["contentWidth"]!.GetValue<double>() == 640, "updateSettings contentWidth");
u = await Call(Methods.UpdateSettings, new JsonObject { ["contentWidth"] = null });
Check(u["contentWidth"] is null, "updateSettings contentWidth null is full width");
Check(await Err(Methods.UpdateSettings, new JsonObject { ["contentWidth"] = 300 }) is not null, "contentWidth under 400 is an error");
u = await Call(Methods.UpdateSettings, new JsonObject { ["mode"] = "dark", ["name"] = "tinte" });
Check(u["mode"]!.ToString() == "dark" && u["name"]!.ToString() == "tinte", "updateSettings mode and name");
Check(await Err(Methods.UpdateSettings, new JsonObject { ["fontSize"] = 3 }) is { } e2 && e2.Contains("fontSize"), "unknown setting is an error");
Check(await Err(Methods.UpdateSettings, new JsonObject { ["zoom"] = 1.2, ["colors"] = new JsonObject { ["links"] = "neon" } }) is not null && await Zoom() == 1.0,
    "a bad field changes nothing (zoom stays 1.0)");

// ---- zoom bounds ----
u = await Call(Methods.UpdateSettings, new JsonObject { ["zoom"] = 1.5 });
Check(u["zoom"]!.GetValue<double>() == 1.5, "zoom 1.5");
u = await Call(Methods.UpdateSettings, new JsonObject { ["zoom"] = 1.25 });
Check(u["zoom"]!.GetValue<double>() == 1.3, "zoom 1.25 rounds to 1.3");
Check(await Err(Methods.UpdateSettings, new JsonObject { ["zoom"] = 0.4 }) is not null, "zoom 0.4 is an error");
Check(await Err(Methods.UpdateSettings, new JsonObject { ["zoom"] = 2.1 }) is not null, "zoom 2.1 is an error");
await Call(Methods.UpdateSettings, new JsonObject { ["zoom"] = 2.0 });
await Post(new JsonObject { ["type"] = "zoom", ["step"] = 1 });
await Task.Delay(200);
Check(await Zoom() == 2.0, "Ctrl+wheel up at 200 % stays at 200 %");
await Post(new JsonObject { ["type"] = "zoom", ["step"] = -1 });
await Until(async () => await Zoom() == 1.9);
Check(await Zoom() == 1.9, "Ctrl+wheel down: 190 %");
await Post(new JsonObject { ["type"] = "zoom", ["step"] = 0 });
await Until(async () => await Zoom() == 1.0);
Check(await Zoom() == 1.0, "zoom message step 0 resets to 100 %");
await Call(Methods.UpdateSettings, new JsonObject { ["zoom"] = 0.5 });
await Post(new JsonObject { ["type"] = "shortcut", ["key"] = "ctrl+minus" });
await Task.Delay(200);
Check(await Zoom() == 0.5, "Ctrl+Minus at 50 % stays at 50 %");
await Post(new JsonObject { ["type"] = "shortcut", ["key"] = "ctrl+plus" });
await Until(async () => await Zoom() == 0.6);
Check(await Zoom() == 0.6, "forwarded Ctrl+Plus zooms in");
await Post(new JsonObject { ["type"] = "shortcut", ["key"] = "ctrl+0" });
await Until(async () => await Zoom() == 1.0);
Check(await Zoom() == 1.0, "forwarded Ctrl+0 resets the zoom");

// Zoom scales only the document content (11.3): the page gets the value, the web view stays at 100 %.
{
    async Task<string?> PageEval(string script) =>
        (await Call("debug", new JsonObject { ["action"] = "eval", ["script"] = script }))["result"]?.ToString();
    var dprBefore = await PageEval("String(window.devicePixelRatio)");
    await Call(Methods.UpdateSettings, new JsonObject { ["zoom"] = 1.5 });
    string? pageZoom = null;
    await Until(async () => (pageZoom = await PageEval("document.documentElement.style.getPropertyValue('--zb-zoom')")) == "1.5", 3000);
    var dprAfter = await PageEval("String(window.devicePixelRatio)");
    Check(pageZoom == "1.5" && dprAfter == dprBefore, $"zoom 150 % reaches the page as --zb-zoom {pageZoom}; the web view keeps its scale ({dprBefore} to {dprAfter})");
    await Call(Methods.UpdateSettings, new JsonObject { ["zoom"] = 1.0 });
    await Until(async () => await PageEval("document.documentElement.style.getPropertyValue('--zb-zoom')") == "1", 3000);
    Check(await PageEval("document.documentElement.style.getPropertyValue('--zb-zoom')") == "1", "zoom 100 % goes back to the page");
}

// ---- keymap ----
var ka = W("keep", "keymap-a.md");
var kb = W("keep", "keymap-b.md");
File.WriteAllText(ka, "a\n");
File.WriteAllText(kb, "b\n");
await Call(Methods.Open, new JsonObject { ["paths"] = new JsonArray(kb, ka), ["focus"] = true });
var km = await Call(Methods.UpdateSettings, new JsonObject { ["keymap"] = new JsonObject { ["closeTab"] = "Ctrl+Alt+W" } });
Check(km["keymap"]!["closeTab"]!.ToString() == "ctrl+alt+w", "updateSettings keymap: closeTab is ctrl+alt+w (normalized)");
await Post(new JsonObject { ["type"] = "shortcut", ["key"] = "ctrl+w" });
await Task.Delay(600);
Check(await TabByPath(ka) is not null, "the old chord ctrl+w no longer closes the tab");
await Post(new JsonObject { ["type"] = "shortcut", ["key"] = "ctrl+alt+w" });
await Until(async () => await TabByPath(ka) is null);
Check(await TabByPath(ka) is null, "the new chord ctrl+alt+w closes the tab");
Check(await Err(Methods.UpdateSettings, new JsonObject { ["keymap"] = new JsonObject { ["closeTab"] = "ctrl+n" } }) is { } e3 && e3.Contains("newTab"), "a chord in use is an error that names the other action");
Check(await Err(Methods.UpdateSettings, new JsonObject { ["keymap"] = new JsonObject { ["closeTab"] = "w" } }) is not null, "a chord without ctrl or alt is an error");
Check(await Err(Methods.UpdateSettings, new JsonObject { ["keymap"] = new JsonObject { ["closeTab"] = "ctrl+4" } }) is not null, "ctrl+4 is fixed");
Check(await Err(Methods.UpdateSettings, new JsonObject { ["keymap"] = new JsonObject { ["fly"] = "ctrl+q" } }) is not null, "an unknown action is an error");
km = await Call(Methods.UpdateSettings, new JsonObject { ["keymap"] = new JsonObject { ["zoomIn"] = "f6", ["find"] = null } });
Check(km["keymap"]!["zoomIn"]!.ToString() == "f6" && km["keymap"]!["find"] is null, "keymap: f6 without modifier and null unbinds");
await Post(new JsonObject { ["type"] = "shortcut", ["key"] = "f6" });
await Until(async () => await Zoom() == 1.1);
Check(await Zoom() == 1.1, "the remapped f6 zooms in");
km = await Call(Methods.UpdateSettings, new JsonObject { ["keymap"] = new JsonObject { ["closeTab"] = "default", ["zoomIn"] = "default", ["find"] = "default" }, ["zoom"] = 1.0 });
Check(km["keymap"]!["closeTab"]!.ToString() == "ctrl+w" && km["keymap"]!["zoomIn"]!.ToString() == "ctrl+plus" && km["keymap"]!["find"]!.ToString() == "ctrl+f", "\"default\" restores the default chords");

// ---- new sheets ----
Directory.CreateDirectory(W("cur"));
var curFile = W("cur", "current.md");
File.WriteAllText(curFile, "# Current\n");
var fixedDir = W("fixed");
var ns = await Call(Methods.UpdateSettings, new JsonObject { ["newSheet"] = new JsonObject { ["location"] = "fixedFolder", ["folder"] = fixedDir } });
Check(ns["newSheet"]!["location"]!.ToString() == "fixedFolder" && ns["newSheet"]!["folder"]!.ToString() == fixedDir, "updateSettings newSheet fixedFolder");
var n1 = (await Call(Methods.New))["tab"]!;
Check(n1["path"]!.ToString() == Path.Combine(fixedDir, "Untitled.md") && File.Exists(Path.Combine(fixedDir, "Untitled.md")), "new in the fixed folder creates Untitled.md (the folder is created too)");
var n2 = (await Call(Methods.New))["tab"]!;
Check(n2["path"]!.ToString() == Path.Combine(fixedDir, "Untitled 2.md"), "the next new sheet is Untitled 2.md");
File.WriteAllText(Path.Combine(fixedDir, "Untitled 3.md"), "taken");
var n3 = (await Call(Methods.New))["tab"]!;
Check(n3["path"]!.ToString() == Path.Combine(fixedDir, "Untitled 4.md") && File.ReadAllText(Path.Combine(fixedDir, "Untitled 3.md")) == "taken", "a name in use is skipped and never overwritten");
await Call(Methods.UpdateSettings, new JsonObject { ["newSheet"] = new JsonObject { ["location"] = "currentFolder" } });
await Call(Methods.Open, new JsonObject { ["paths"] = new JsonArray(curFile), ["focus"] = true });
var n4 = (await Call(Methods.New))["tab"]!;
Check(n4["path"]!.ToString() == W("cur", "Untitled.md"), "new in the folder of the current tab");
await Call(Methods.UpdateSettings, new JsonObject { ["newSheet"] = new JsonObject { ["location"] = "ask" } });
var n5 = (await Call(Methods.New))["tab"]!;
Check(n5["path"] is null, "with ask, the pipe makes an in-memory untitled tab");
await Call(Methods.CloseTab, new JsonObject { ["tabId"] = n5["tabId"]!.ToString() });
var explicitPath = W("explicit", "given.md");
var n6 = (await Call(Methods.New, new JsonObject { ["path"] = explicitPath }))["tab"]!;
Check(n6["path"]!.ToString() == explicitPath && File.Exists(explicitPath), "new with a path creates that file");
Check(await Err(Methods.New, new JsonObject { ["path"] = curFile }) is not null && File.ReadAllText(curFile) == "# Current\n", "new with an existing path is an error and the file stays");

// ---- clean up of empty new sheets ----
await Call(Methods.CloseTab, new JsonObject { ["tabId"] = n1["tabId"]!.ToString() });
Check(!File.Exists(Path.Combine(fixedDir, "Untitled.md")), "closing an empty new sheet deletes its file");
await Call(Methods.Editor, new JsonObject { ["tabId"] = n2["tabId"]!.ToString(), ["op"] = "setText", ["args"] = new JsonObject { ["text"] = "hello\n" } });
await Call(Methods.CloseTab, new JsonObject { ["tabId"] = n2["tabId"]!.ToString() });
Check(File.Exists(Path.Combine(fixedDir, "Untitled 2.md")) && File.ReadAllText(Path.Combine(fixedDir, "Untitled 2.md")).Contains("hello"), "a new sheet with text is kept");
await Call(Methods.CloseTab, new JsonObject { ["tabId"] = n6["tabId"]!.ToString() });
Check(File.Exists(explicitPath), "a file that an agent named with new is never deleted");
var userEmpty = W("cur", "empty-by-user.md");
File.WriteAllText(userEmpty, "");
var opened = (JsonArray)(await Call(Methods.Open, new JsonObject { ["paths"] = new JsonArray(userEmpty) }))["tabs"]!;
await Call(Methods.CloseTab, new JsonObject { ["tabId"] = opened[0]!["tabId"]!.ToString() });
Check(File.Exists(userEmpty), "an empty file that the user opened is never deleted");
File.WriteAllText(W("cur", "Untitled 2.md"), "");
await Call(Methods.UpdateSettings, new JsonObject { ["newSheet"] = new JsonObject { ["location"] = "currentFolder" } });
await Call(Methods.FocusTab, new JsonObject { ["tabId"] = (await TabByPath(curFile))!["tabId"]!.ToString() });
var n7 = (await Call(Methods.New))["tab"]!;
Check(n7["path"]!.ToString() == W("cur", "Untitled 3.md"), "new skips an empty Untitled 2.md that exists");
await Call(Methods.CloseTab, new JsonObject { ["tabId"] = n7["tabId"]!.ToString() });
Check(File.Exists(W("cur", "Untitled 2.md")) && !File.Exists(W("cur", "Untitled 3.md")), "only the file Zettelblock created goes away");

// ---- rename ----
Directory.CreateDirectory(W("ren"));
var ra = W("ren", "a.md");
File.WriteAllText(ra, "# A\n\nText.\n");
File.WriteAllText(W("ren", "exists.md"), "other\n");
var rtab = (JsonArray)(await Call(Methods.Open, new JsonObject { ["paths"] = new JsonArray(ra) }))["tabs"]!;
var rid = rtab[0]!["tabId"]!.ToString();
await Call(Methods.Editor, new JsonObject { ["tabId"] = rid, ["op"] = "insert", ["args"] = new JsonObject { ["text"] = "Unsaved line.\n", ["at"] = "end" } });
var r1 = await Call(Methods.Rename, new JsonObject { ["tabId"] = rid, ["name"] = "b" });
Check(r1["tab"]!["path"]!.ToString() == W("ren", "b.md") && !File.Exists(ra) && File.Exists(W("ren", "b.md")), "rename without an extension keeps .md");
Check(File.ReadAllText(W("ren", "b.md")).Contains("Unsaved line."), "rename writes the pending edit first");
var r2 = await Call(Methods.Rename, new JsonObject { ["tabId"] = rid, ["name"] = "c.markdown" });
Check(r2["tab"]!["path"]!.ToString() == W("ren", "c.markdown") && File.Exists(W("ren", "c.markdown")), "rename with an extension");
Check(await Err(Methods.Rename, new JsonObject { ["tabId"] = rid, ["name"] = "exists.md" }) is { } e4 && e4.Contains("exists"), "rename to an existing name is an error");
Check(File.ReadAllText(W("ren", "exists.md")) == "other\n" && File.Exists(W("ren", "c.markdown")), "the existing file and the tab file stay the same");
Check(await Err(Methods.Rename, new JsonObject { ["tabId"] = rid, ["name"] = "bad:name" }) is not null, "rename with a bad character is an error");
Check(await Err(Methods.Rename, new JsonObject { ["tabId"] = rid, ["name"] = "..\\up" }) is not null, "rename with a path is an error");
var r3 = await Call(Methods.Rename, new JsonObject { ["tabId"] = rid, ["name"] = "C" });
Check(r3["tab"]!["path"]!.ToString() == W("ren", "C.markdown"), "rename that changes only the case");
await Task.Delay(500);
var rinfo = await TabByPath(W("ren", "C.markdown"));
Check(rinfo?["deletedOnDisk"]?.GetValue<bool>() == false, "the watcher does not report the rename as a delete");
File.WriteAllText(W("ren", "C.markdown"), "# Changed outside\n");
string? rtext = null;
await Until(async () => (rtext = (await Call(Methods.Editor, new JsonObject { ["tabId"] = rid, ["op"] = "read" }))["text"]?.ToString()) == "# Changed outside\n", 4000);
Check(rtext == "# Changed outside\n", "the watcher follows the new name");
var untitledId = (await Call(Methods.UpdateSettings, new JsonObject { ["newSheet"] = new JsonObject { ["location"] = "ask" } }) is not null)
    ? (await Call(Methods.New))["tab"]!["tabId"]!.ToString() : "";
Check(await Err(Methods.Rename, new JsonObject { ["tabId"] = untitledId, ["name"] = "x" }) is not null, "rename of an untitled tab is an error");
await Call(Methods.CloseTab, new JsonObject { ["tabId"] = untitledId });

// ---- spell check (section 16) ----
{
    JsonArray Langs(JsonNode settings) => (JsonArray)settings["spellcheck"]!["languages"]!;
    var defaults = Langs(await Call(Methods.GetSettings));
    Console.WriteLine("default spell languages: " + defaults.ToJsonString());
    Check(defaults.Count > 0, "default spell languages come from the Windows languages of the user");
    var sp = await Call(Methods.UpdateSettings, new JsonObject { ["spellcheck"] = new JsonObject { ["languages"] = new JsonArray("EN-gb", "en-US") } });
    Check(Langs(sp).ToJsonString() == "[\"en-GB\",\"en-US\"]", "updateSettings spellcheck.languages, with the tag spelling of Windows");
    Check(await Err(Methods.UpdateSettings, new JsonObject { ["spellcheck"] = new JsonObject { ["languages"] = new JsonArray("en-US", "zz-ZZ") } }) is { } e5 && e5.Contains("zz-ZZ") && e5.Contains("en-US"),
        "an unsupported language is an error that names it and lists the supported ones");
    Check(Langs(await Call(Methods.GetSettings)).Count == 2, "a bad language changes nothing");
    Check(await Err(Methods.UpdateSettings, new JsonObject { ["spellcheck"] = new JsonObject { ["dictionary"] = "x" } }) is not null, "an unknown spellcheck field is an error");

    async Task<List<JsonObject>> AllPosted(string type) =>
        ((JsonArray)(await Call("debug", new JsonObject { ["action"] = "posted", ["type"] = type }))["messages"]!).OfType<JsonObject>().ToList();
    async Task<JsonObject?> LastPosted(string type) => (await AllPosted(type)).LastOrDefault();
    // The page spell-checks its own tabs too, so a result of the page can come after the one that a check asked for.
    async Task<JsonObject?> WaitPosted(string type, Func<JsonObject, bool> match)
    {
        JsonObject? found = null;
        await Until(async () => (found = (await AllPosted(type)).LastOrDefault(match)) is not null, 4000);
        return found;
    }
    var text = "The colour of the xqzvbt is grey, and the color is gray.";
    await Post(new JsonObject { ["type"] = "spell", ["reqId"] = "s1", ["chunks"] = new JsonArray(new JsonObject { ["id"] = 7, ["text"] = text }, new JsonObject { ["id"] = "b", ["text"] = "All fine here." }) });
    var res = await WaitPosted("spellResult", m => m["reqId"]?.ToString() == "s1");
    // The page finds each result by its chunk id, so the results may come in any order.
    var spellResults = (res?["results"] as JsonArray)?.OfType<JsonObject>().ToList() ?? [];
    JsonObject? ResultOf(string id) => spellResults.FirstOrDefault(r => r["id"]?.ToString() == id);
    var numbered = ResultOf("7");
    var errs = numbered?["errors"] as JsonArray;
    Check(spellResults.Count == 2 && numbered?["id"] is JsonValue n && n.TryGetValue<int>(out var seven) && seven == 7 && ResultOf("b") is not null,
        "spellResult keeps the chunk ids (number and string): " + res?["results"]?.ToJsonString());
    Check(errs?.Count == 1 && errs[0]!["start"]!.GetValue<int>() == text.IndexOf("xqzvbt") && errs[0]!["length"]!.GetValue<int>() == 6,
        "spellResult: only the word wrong in both en-GB and en-US is an error: " + errs?.ToJsonString());
    Check((ResultOf("b")?["errors"] as JsonArray)?.Count == 0, "a correct chunk has no errors");

    await Post(new JsonObject { ["type"] = "spellSuggest", ["reqId"] = "g1", ["word"] = "harbr" });
    var sug = await WaitPosted("spellSuggestResult", m => m["reqId"]?.ToString() == "g1");
    var sugList = sug?["suggestions"] as JsonArray;
    Console.WriteLine("suggestions: " + sugList?.ToJsonString());
    Check(sugList is { Count: > 0 and <= 8 }, "spellSuggestResult has 1 to 8 suggestions");

    var changedBefore = ((JsonArray)(await Call("debug", new JsonObject { ["action"] = "posted", ["type"] = "spellChanged" }))["messages"]!).Count;
    await Post(new JsonObject { ["type"] = "spellAdd", ["word"] = "xqzvbt" });
    await Until(async () => ((JsonArray)(await Call(Methods.GetSettings))["spellcheck"]!["words"]!).Count == 1);
    Check(((JsonArray)(await Call(Methods.GetSettings))["spellcheck"]!["words"]!).ToJsonString() == "[\"xqzvbt\"]", "spellAdd puts the word in the personal list");
    var changedAfter = ((JsonArray)(await Call("debug", new JsonObject { ["action"] = "posted", ["type"] = "spellChanged" }))["messages"]!).Count;
    Check(changedAfter > changedBefore, "spellAdd sends spellChanged");
    await Post(new JsonObject { ["type"] = "spell", ["reqId"] = "s2", ["chunks"] = new JsonArray(new JsonObject { ["id"] = 1, ["text"] = text }) });
    res = await WaitPosted("spellResult", m => m["reqId"]?.ToString() == "s2");
    Check((res?["results"]?[0]?["errors"] as JsonArray)?.Count == 0, "a word in the personal list is no longer an error");
    var ignoreText = "Here is blorpish.";
    await Post(new JsonObject { ["type"] = "spellIgnore", ["word"] = "blorpish" });
    await Task.Delay(200);
    await Post(new JsonObject { ["type"] = "spell", ["reqId"] = "s3", ["chunks"] = new JsonArray(new JsonObject { ["id"] = 1, ["text"] = ignoreText }) });
    res = await WaitPosted("spellResult", m => m["reqId"]?.ToString() == "s3");
    Check((res?["results"]?[0]?["errors"] as JsonArray)?.Count == 0, "spellIgnore: the word is not an error in this session");
    Check(!((JsonArray)(await Call(Methods.GetSettings))["spellcheck"]!["words"]!).ToJsonString().Contains("blorpish"), "spellIgnore does not add the word to the personal list");
    sp = await Call(Methods.UpdateSettings, new JsonObject { ["spellcheck"] = new JsonObject { ["words"] = new JsonArray() } });
    Check(((JsonArray)sp["spellcheck"]!["words"]!).Count == 0, "updateSettings spellcheck.words replaces the list");
    await Call(Methods.UpdateSettings, new JsonObject { ["spellcheck"] = new JsonObject { ["enabled"] = false } });
    await Post(new JsonObject { ["type"] = "spell", ["reqId"] = "s4", ["chunks"] = new JsonArray(new JsonObject { ["id"] = 1, ["text"] = text }) });
    res = await WaitPosted("spellResult", m => m["reqId"]?.ToString() == "s4");
    Check((res?["results"]?[0]?["errors"] as JsonArray)?.Count == 0, "with spell check off, spellResult has no errors");
    var settingsMsg = await LastPosted("settings");
    Check(settingsMsg?["spellcheck"]?.GetValue<bool>() == false, "the settings message to the Editor carries spellcheck as enabled (false)");
    await Call(Methods.UpdateSettings, new JsonObject { ["spellcheck"] = new JsonObject { ["enabled"] = true } });
}

// ---- show logo ----
{
    var lg = await Call(Methods.UpdateSettings, new JsonObject { ["showLogo"] = false });
    Check(lg["showLogo"]!.GetValue<bool>() == false, "showLogo false");
    lg = await Call(Methods.UpdateSettings, new JsonObject { ["showLogo"] = true });
    Check(lg["showLogo"]!.GetValue<bool>(), "showLogo true");
    Check(await Err(Methods.UpdateSettings, new JsonObject { ["showLogo"] = "yes" }) is not null, "showLogo must be true or false");
}

// ---- flashSeconds: the highlight on outside and agent changes (3.5) ----
{
    Check(s["flashSeconds"]!.GetValue<int>() == 5, "first start with no settings file: the highlight lasts 5 s");
    async Task<string?> FlashCss() =>
        (await Call("debug", new JsonObject { ["action"] = "eval", ["script"] = "document.documentElement.style.getPropertyValue('--zb-flash-duration')" }))["result"]?.GetValue<string?>();
    var fl = await Call(Methods.UpdateSettings, new JsonObject { ["flashSeconds"] = 3 });
    string? css = null;
    await Until(async () => (css = await FlashCss()) == "3s", 3000);
    Check(fl["flashSeconds"]!.GetValue<int>() == 3 && css == "3s", "flashSeconds 3 reaches the editor: " + css);
    Check(await Err(Methods.UpdateSettings, new JsonObject { ["flashSeconds"] = 4 }) is not null, "flashSeconds must be 0, 1, 2, 3, or 5");
    Check(await Err(Methods.UpdateSettings, new JsonObject { ["flashSeconds"] = "2" }) is not null, "flashSeconds must be a number");
    // An agent can set 1 to 5 seconds. The pipe refuses 0, and the page may choose it.
    var flashOff = await Err(Methods.UpdateSettings, new JsonObject { ["flashSeconds"] = 0 });
    Check(flashOff == AgentPermissions.FlashOffMessage && (await Call(Methods.GetSettings))["flashSeconds"]!.GetValue<int>() == 3,
        "an agent cannot turn off the highlight: " + flashOff);
    await Call("debug", new JsonObject { ["action"] = "eval", ["script"] = "window.zettelblock.shellCall('updateSettings', { flashSeconds: 0 }); 0" });
    await Until(async () => (css = await FlashCss()) == "0s", 3000);
    Check(css == "0s" && (await Call(Methods.GetSettings))["flashSeconds"]!.GetValue<int>() == 0, "the Settings page can turn the highlight off");
    fl = await Call(Methods.UpdateSettings, new JsonObject { ["flashSeconds"] = 5 });
    Check(fl["flashSeconds"]!.GetValue<int>() == 5, "flashSeconds back to the default, 5");

    // The highlight color is colors.flash: a named color uses its see-through variant (3.5).
    async Task<string?> FlashColor() =>
        (await Call("debug", new JsonObject { ["action"] = "eval", ["script"] = "document.documentElement.style.getPropertyValue('--flash')" }))["result"]?.GetValue<string?>();
    var fc = await Call(Methods.UpdateSettings, new JsonObject { ["colors"] = new JsonObject { ["flash"] = "teal" } });
    string? flashColor = null;
    await Until(async () => (flashColor = await FlashColor()) == "var(--c-teal-hl)", 3000);
    Check(fc["colors"]!["flash"]!.ToString() == "teal" && flashColor == "var(--c-teal-hl)", "colors.flash teal reaches the editor as the see-through teal: " + flashColor);
    Check(await Err(Methods.UpdateSettings, new JsonObject { ["colors"] = new JsonObject { ["flash"] = "neon" } }) is not null, "colors.flash must be a named color");
    fc = await Call(Methods.UpdateSettings, new JsonObject { ["colors"] = new JsonObject { ["flash"] = null } });
    await Until(async () => (flashColor = await FlashColor()) == "", 3000);
    Check(fc["colors"]!["flash"] is null && flashColor == "", "colors.flash null goes back to the theme color");
}

// ---- file types and view modes (section 17) ----
var typesJson = W("types", "data.json");
{
    Directory.CreateDirectory(W("types"));
    var txt = W("types", "notes.txt");
    var log = W("types", "app.log");
    var csv = W("types", "table.csv");
    var tsv = W("types", "table.tsv");
    var semi = W("types", "semi.csv");
    var big = W("types", "big.csv");
    File.WriteAllText(txt, "Some # text that is not a heading.\n");
    File.WriteAllText(log, "2026-10-28 12:00:00 start\n");
    File.WriteAllText(typesJson, "{ \"a\": 1 }\n");
    File.WriteAllText(csv, "name,count\napple,3\n");
    File.WriteAllText(tsv, "name\tcount\napple\t3\n");
    File.WriteAllText(semi, "name;count\napple;3\n");
    var bigText = new StringBuilder("left,right\n");
    while (bigText.Length <= 350_000) bigText.Append("12345,67890\n");
    File.WriteAllText(big, bigText.ToString());
    Console.WriteLine($"big.csv has {bigText.Length} characters");

    string[] files = [txt, log, typesJson, csv, tsv, semi, big];
    var openedTypes = (JsonArray)(await Call(Methods.Open, new JsonObject { ["paths"] = new JsonArray(files.Select(f => (JsonNode?)f).ToArray()) }))["tabs"]!;
    string Id(JsonNode tab) => tab["tabId"]!.ToString();
    string? ModeOf(JsonNode? tab) => tab?["mode"]?.ToString();
    bool TooLarge(JsonNode? tab) => tab?["tooLarge"]?.GetValue<bool>() == true;
    Check(ModeOf(openedTypes[0]) == "plain" && ModeOf(openedTypes[1]) == "plain" && ModeOf(openedTypes[2]) == "plain", "open: .txt, .log, and .json are plain");
    Check(ModeOf(openedTypes[3]) == "table" && ModeOf(openedTypes[4]) == "table" && ModeOf(openedTypes[5]) == "table", "open: .csv, .tsv, and a semicolon .csv are table");
    Check(ModeOf(openedTypes[6]) == "plain" && TooLarge(openedTypes[6]), "open: a csv over 350,000 characters is plain with tooLarge");
    Check(openedTypes.Take(6).All(t => !TooLarge(t)), "the small files are not tooLarge");
    var listed = await Tabs();
    JsonObject? Listed(string path) => listed.OfType<JsonObject>().FirstOrDefault(t => string.Equals(t["path"]?.ToString(), path, StringComparison.OrdinalIgnoreCase));
    Check(ModeOf(Listed(txt)) == "plain" && ModeOf(Listed(csv)) == "table" && ModeOf(Listed(big)) == "plain" && TooLarge(Listed(big)) && ModeOf(Listed(keepFile)) == "markdown",
        "listTabs has mode and tooLarge for each tab");

    async Task<List<JsonObject>> PostedOf(string type) =>
        ((JsonArray)(await Call("debug", new JsonObject { ["action"] = "posted", ["type"] = type }))["messages"]!).OfType<JsonObject>().ToList();
    var opens = await PostedOf("open");
    JsonObject? OpenMsg(JsonNode tab) => opens.LastOrDefault(m => m["docId"]?.ToString() == Id(tab));
    bool Has(JsonObject? m, string mode, string? fileType, bool tooLarge) =>
        m is not null && m["mode"]?.ToString() == mode && m["fileType"]?.ToString() == fileType && m["tooLarge"]?.GetValue<bool>() == tooLarge;
    Check(Has(OpenMsg(openedTypes[0]), "plain", "txt", false) && Has(OpenMsg(openedTypes[1]), "plain", "log", false) && Has(OpenMsg(openedTypes[2]), "plain", "json", false),
        "the open messages carry mode, fileType, and tooLarge (txt, log, json)");
    Check(Has(OpenMsg(openedTypes[3]), "table", "csv", false) && Has(OpenMsg(openedTypes[4]), "table", "tsv", false) && Has(OpenMsg(openedTypes[6]), "plain", "csv", true),
        "the open messages carry mode, fileType, and tooLarge (csv, tsv, big csv)");
    opens.Clear();

    // Switch and back.
    var csvId = Id(openedTypes[3]);
    var sw = await Call(Methods.SetViewMode, new JsonObject { ["tabId"] = csvId, ["mode"] = "plain" });
    Check(ModeOf(sw["tab"]) == "plain" && !TooLarge(sw["tab"]), "setViewMode csv to plain");
    var modeMsg = (await PostedOf("mode")).LastOrDefault();
    Check(modeMsg?["docId"]?.ToString() == csvId && Has(modeMsg, "plain", "csv", false), "setViewMode posts a mode message: " + modeMsg?.ToJsonString());
    JsonNode? StoredModes() { try { return JsonNode.Parse(File.ReadAllText(settingsFile))?["viewModes"]; } catch (Exception) { return null; } }
    await Until(async () => { await Task.Yield(); return StoredModes()?[csv]?.ToString() == "plain"; }, 4000);
    Check(StoredModes()?[csv]?.ToString() == "plain", "settings.json viewModes has the pick that is not the default");
    sw = await Call(Methods.SetViewMode, new JsonObject { ["tabId"] = csvId, ["mode"] = "table" });
    Check(ModeOf(sw["tab"]) == "table", "setViewMode csv back to table");
    await Until(async () => { await Task.Yield(); return StoredModes()?[csv] is null; }, 4000);
    Check(StoredModes()?[csv] is null, "picking the default again removes the viewModes entry");
    Check(await Err(Methods.SetViewMode, new JsonObject { ["tabId"] = Id(openedTypes[0]), ["mode"] = "table" }) is { } te && te.Contains(".csv"), "setViewMode table on a .txt file is an error");
    Check(await Err(Methods.SetViewMode, new JsonObject { ["tabId"] = csvId, ["mode"] = "source" }) is { } me && me.Contains("markdown, plain, or table"), "setViewMode with a bad mode lists the three modes");
    Check(await Err(Methods.SetViewMode, new JsonObject { ["tabId"] = csvId }) is not null, "setViewMode without a mode is an error");
    var bigSwitch = await Call(Methods.SetViewMode, new JsonObject { ["tabId"] = Id(openedTypes[6]), ["mode"] = "table" });
    Check(ModeOf(bigSwitch["tab"]) == "plain" && TooLarge(bigSwitch["tab"]), "table for a too large csv gives plain and tooLarge, not an error");
    await Call(Methods.FocusTab, new JsonObject { ["tabId"] = Id(openedTypes[0]) });
    var active = await Call(Methods.SetViewMode, new JsonObject { ["mode"] = "markdown" });
    Check(active["tab"]?["tabId"]?.ToString() == Id(openedTypes[0]) && ModeOf(active["tab"]) == "markdown", "setViewMode without tabId changes the active tab");
    await Call(Methods.SetViewMode, new JsonObject { ["mode"] = "plain" });

    // Rename: a new extension gets its default mode, the same extension keeps the mode.
    var rTxt = await Call(Methods.Rename, new JsonObject { ["tabId"] = Id(openedTypes[0]), ["name"] = "notes.md" });
    Check(ModeOf(rTxt["tab"]) == "markdown", "rename .txt to .md changes the mode to markdown");
    var renameMsg = (await PostedOf("mode")).LastOrDefault();
    Check(renameMsg?["docId"]?.ToString() == Id(openedTypes[0]) && Has(renameMsg, "markdown", "md", false), "rename to a new extension posts a mode message with the new fileType");
    await Call(Methods.SetViewMode, new JsonObject { ["tabId"] = csvId, ["mode"] = "plain" });
    var modeCount = (await PostedOf("mode")).Count;
    var rCsv = await Call(Methods.Rename, new JsonObject { ["tabId"] = csvId, ["name"] = "renamed" });
    var renamedCsv = W("types", "renamed.csv");
    Check(rCsv["tab"]?["path"]?.ToString() == renamedCsv && ModeOf(rCsv["tab"]) == "plain", "rename with the same extension keeps the mode (plain)");
    Check((await PostedOf("mode")).Count == modeCount, "rename with the same extension posts no mode message");
    await Until(async () => { await Task.Yield(); return StoredModes()?[renamedCsv]?.ToString() == "plain"; }, 4000);
    Check(StoredModes()?[renamedCsv]?.ToString() == "plain" && StoredModes()?[csv] is null, "the viewModes entry moves to the new path");

    // open with a mode, and a stored mode for a later open.
    var openMode = (JsonArray)(await Call(Methods.Open, new JsonObject { ["paths"] = new JsonArray(typesJson), ["mode"] = "markdown" }))["tabs"]!;
    Check(ModeOf(openMode[0]) == "markdown", "open with mode switches a tab that is already open");
    await Call(Methods.SetViewMode, new JsonObject { ["tabId"] = Id(openMode[0]), ["mode"] = "plain" });
    var yaml = W("types", "conf.yaml");
    Check(await Err(Methods.Open, new JsonObject { ["paths"] = new JsonArray(yaml), ["create"] = true, ["mode"] = "table" }) is { } ye && ye.Contains(".csv") && !File.Exists(yaml),
        "open with table for a .yaml file is an error and creates nothing");
    Check(await Err(Methods.Open, new JsonObject { ["paths"] = new JsonArray(typesJson), ["mode"] = "grid" }) is not null, "open with a bad mode is an error");
    var semiId = Id(openedTypes[5]);
    await Call(Methods.SetViewMode, new JsonObject { ["tabId"] = semiId, ["mode"] = "plain" });
    await Call(Methods.CloseTab, new JsonObject { ["tabId"] = semiId });
    var reopened = (JsonArray)(await Call(Methods.Open, new JsonObject { ["paths"] = new JsonArray(semi) }))["tabs"]!;
    Check(ModeOf(reopened[0]) == "plain", "a later open of the same path uses the stored mode");
    var newYaml = (JsonArray)(await Call(Methods.Open, new JsonObject { ["paths"] = new JsonArray(yaml), ["create"] = true, ["mode"] = "markdown" }))["tabs"]!;
    Check(ModeOf(newYaml[0]) == "markdown" && File.Exists(yaml), "open with create and a mode");

    foreach (var path in new[] { W("types", "notes.md"), log, tsv, semi, big, renamedCsv, yaml })
    {
        if (await TabByPath(path) is { } t) await Call(Methods.CloseTab, new JsonObject { ["tabId"] = t["tabId"]!.ToString() });
    }
}

// ---- settings popup in the web layer (19.4, 19.5) ----
{
    async Task<JsonNode?> Eval(string script) => (await Call("debug", new JsonObject { ["action"] = "eval", ["script"] = script }))["result"];
    // Runs an expression that can give a promise. The answer is {"ok":value} or {"err":"code: message"}.
    async Task<JsonNode?> Page(string expr)
    {
        await Eval("window.__t = undefined; Promise.resolve().then(() => (" + expr + ")).then(r => window.__t = JSON.stringify({ ok: r ?? null }), e => window.__t = JSON.stringify({ err: (e.code || '') + ': ' + e.message })); 0");
        string? raw = null;
        await Until(async () => (raw = (await Eval("window.__t"))?.GetValue<string?>()) is not null, 5000);
        return raw is null ? null : JsonNode.Parse(raw);
    }
    async Task<JsonObject?> PostedLast(string type) =>
        ((JsonArray)(await Call("debug", new JsonObject { ["action"] = "posted", ["type"] = type }))["messages"]!).LastOrDefault() as JsonObject;
    async Task<bool> PopupOpen() => (await Eval("window.zettelblock.settings.isOpen"))?.GetValue<bool>() == true;

    // The debug outbox keeps the last 200 messages only, so read host from the page.
    var host = await Eval("JSON.stringify(window.zettelblock.ui.host)");
    var hostObj = host is null ? null : JsonNode.Parse(host.GetValue<string>());
    // The file base of each shell on Windows (18.3.6).
    var fileBase = "https://zettelblockfile.localhost/";
    Check(hostObj?["platform"]?.ToString() == "windows" && hostObj?["fileUrlBase"]?.ToString() == fileBase, $"the page got host with the file base of the {shellKind} shell: " + host);
    await Call(Methods.UpdateSettings, new JsonObject { ["zoom"] = 1.1 });
    var changed = await PostedLast("settingsChanged");
    Check(changed?["zoom"]?.GetValue<double>() == 1.1 && changed?["keymap"] is JsonObject, "the Shell sends settingsChanged with the full settings after a change");

    // The cog and Ctrl+Comma: the Shell sends command settings, the page opens the popup.
    await Post(new JsonObject { ["type"] = "shortcut", ["key"] = "ctrl+comma" });
    await Until(PopupOpen, 4000);
    Check(await PopupOpen(), "Ctrl+Comma opens the web settings popup");
    Check((await PostedLast("command"))?["action"]?.ToString() == "settings", "the Shell sends command settings");

    // shellCall goes through ControlApi with the checks of an agent.
    var zoomReply = await Page("window.zettelblock.shellCall('updateSettings', { zoom: 1.3 }).then(r => r.zoom)");
    Check(zoomReply?["ok"]?.GetValue<double>() == 1.3 && await Zoom() == 1.3, "shellCall updateSettings changes the setting (zoom 130 %)");
    var nameBefore = (await Call(Methods.GetSettings))["name"]!.ToString();
    var bad = await Page("window.zettelblock.shellCall('updateSettings', { zoom: 3, name: '" + (nameBefore == "tinte" ? "moos" : "tinte") + "' })");
    Check(bad?["err"]?.ToString().StartsWith("shell: ") == true && (await Call(Methods.GetSettings))["name"]!.ToString() == nameBefore,
        "a wrong field in shellCall is an error and changes nothing: " + bad?["err"]);
    // Without the focus the app refuses a maximize in the window code, after the page was let through: the refusal
    // proves the permission as well as a run with the focus, where the window maximizes.
    // The text is NO_FOCUS_REFUSAL of shell-tauri/app/src/lib.rs: a change there needs a change here.
    var maximize = await Page("window.zettelblock.shellCall('windowCommand', { action: 'maximize' })");
    if (noFocus)
        Check(maximize?["err"]?.ToString().Contains("Not done: the app runs with ZETTELBLOCK_NO_FOCUS=1") == true,
            "the page may call the window methods (19.4), and without the focus the maximize is refused: " + maximize?["err"]);
    else
        Check(maximize?["err"] is null, "the page may call the window methods (19.4): " + maximize?["err"]);
    var noEditor = await Page("window.zettelblock.shellCall('editor', { op: 'read' })");
    Check(noEditor?["err"]?.ToString().Contains("does not take editor") == true, "the page cannot call the agent method editor");
    var saveTo = W("popup-save.md");
    var noSave = await Page("window.zettelblock.shellCall('save', { path: " + JsonValue.Create(saveTo).ToJsonString() + " })");
    Check(noSave?["err"]?.ToString().Contains("does not take save") == true && !File.Exists(saveTo), "the page cannot save a tab to a path of its choice");
    var openTo = W("popup-open.md");
    var noOpen = await Page("window.zettelblock.shellCall('open', { paths: [" + JsonValue.Create(openTo).ToJsonString() + "], create: true })");
    Check(noOpen?["err"]?.ToString().Contains("does not take open") == true && !File.Exists(openTo), "the page cannot open or create files");
    var folderBefore = (await Call(Methods.GetSettings))["newSheet"]!["folder"]!.ToString();
    var unc = await Page("window.zettelblock.shellCall('updateSettings', { newSheet: { location: 'fixedFolder', folder: '\\\\\\\\evil-host\\\\share' } })");
    // Refused with the error for a folder that is not on this computer, and the folder stays as it was.
    Check(unc?["err"]?.ToString().EndsWith("New sheets can only be saved to a folder on this computer.") == true && (await Call(Methods.GetSettings))["newSheet"]!["folder"]!.ToString() == folderBefore,
        "the page cannot set a UNC folder for new sheets: " + unc?["err"]);
    var local = await Page("window.zettelblock.shellCall('updateSettings', { newSheet: { folder: " + JsonValue.Create(work).ToJsonString() + " } }).then(r => r.newSheet.folder)");
    Check(local?["ok"]?.ToString() == work, "the page can set a local folder for new sheets");
    await Call(Methods.UpdateSettings, new JsonObject { ["newSheet"] = new JsonObject { ["location"] = "currentFolder", ["folder"] = folderBefore } });
    var file = await Page("window.zettelblock.shellCall('openExternal', { target: 'file:///C:/Windows/notepad.exe' })");
    Check(file?["err"]?.ToString().Contains("https link") == true, "openExternal refuses a local file");
    var notices = await Page("window.zettelblock.shellCall('readNotices').then(r => r.text.slice(0, 200))");
    Check(notices?["ok"]?.ToString().Contains("hird") == true, "readNotices gives THIRD_PARTY_NOTICES.md");
    var spellInfo = await Page("window.zettelblock.shellCall('spellInfo').then(r => r.supported.length + ' ' + r.addHint.target)");
    Check(spellInfo?["ok"]?.ToString() is { } si && !si.StartsWith("0 ") && si.EndsWith("ms-settings:regionlanguage"), "spellInfo lists the Windows languages: " + spellInfo?["ok"]);
    // Settings, Agents (8.1): the page asks for the agents and connects one. Only the skill file changes.
    var agentsInfo = await Page("window.zettelblock.shellCall('agentsInfo').then(r => r.agents.map(a => a.id + ':' + a.detected + ':' + a.installed).join(' ') + ' | ' + r.mcpJson.includes('\"zettelblock\"'))");
    Check(agentsInfo?["ok"]?.ToString().StartsWith("claude:true:false") == true && agentsInfo?["ok"]?.ToString().EndsWith("| true") == true,
        "agentsInfo: Claude Code is found (temp home), no skill yet, the MCP block: " + agentsInfo?["ok"]);
    var claudeSkill = Path.Combine(agentHome, ".claude", "skills", "zettelblock", "SKILL.md");
    var connected = await Page("window.zettelblock.shellCall('agentConnect', { agent: 'claude' }).then(r => r.path)");
    Check(connected?["ok"]?.ToString() == claudeSkill && File.ReadAllText(claudeSkill).Contains("name: zettelblock"), "agentConnect installs the skill for Claude Code");
    var removed = await Page("window.zettelblock.shellCall('agentConnect', { agent: 'claude', remove: true }).then(r => r.path)");
    Check(removed?["ok"]?.ToString() == claudeSkill && !File.Exists(claudeSkill), "agentConnect with remove deletes it");
    var badAgent = await Page("window.zettelblock.shellCall('agentConnect', { agent: 'vim' })");
    Check(badAgent?["err"]?.ToString().Contains("claude, codex, or opencode") == true, "agentConnect refuses an unknown agent");

    // An agent change reaches the open popup.
    await Call(Methods.UpdateSettings, new JsonObject { ["zoom"] = 1.0 });
    await Until(async () => (await Eval("window.zettelblock.ui.settings.zoom"))?.GetValue<double>() == 1.0, 3000);
    Check((await Eval("window.zettelblock.ui.settings.zoom"))?.GetValue<double>() == 1.0, "a change by an agent reaches the page with settingsChanged");

    // Esc closes the popup.
    await Eval("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); 0");
    await Until(async () => !await PopupOpen(), 3000);
    Check(!await PopupOpen(), "Esc closes the popup");
}

// ---- CLI ----
string Cli(params string[] a)
{
    var psi = new ProcessStartInfo(Path.Combine(cliDir, "zblock.exe")) { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
    psi.Environment["ZETTELBLOCK_INSTANCE"] = "dev";
    psi.Environment["ZETTELBLOCK_APP_DIR"] = appDir;
    foreach (var x in a) psi.ArgumentList.Add(x);
    using var p = Process.Start(psi)!;
    var output = p.StandardOutput.ReadToEnd() + p.StandardError.ReadToEnd();
    p.WaitForExit();
    return output.Trim();
}
var z = Cli("zoom", "120");
Check(z == "zoom 120 %" && await Zoom() == 1.2, "zblock zoom 120: " + z);
Check(Cli("zoom", "250").Contains("50 to 200"), "zblock zoom 250 is refused");
var th = Cli("theme", "light", "papier");
Check(th == "theme light papier", "zblock theme light papier: " + th);
var st = Cli("settings");
Check(st.Contains("theme         papier") && st.Contains("zoom          120 %") && st.Contains("key closeTab"), "zblock settings prints text");
var sj = JsonNode.Parse(Cli("settings", "--json"));
Check(sj?["name"]?.ToString() == "papier", "zblock settings --json");
var rn = Cli("rename", W("ren", "C.markdown"), "d.md");
Check(rn.StartsWith("renamed") && File.Exists(W("ren", "d.md")), "zblock rename: " + rn);
var cm = Cli("mode", typesJson, "markdown");
Check(cm.StartsWith("mode ") && cm.Contains("[markdown]"), "zblock mode <file> markdown: " + cm);
Check(Cli("mode", typesJson, "grid").Contains("markdown, plain, or table"), "zblock mode with a bad mode is refused");
Check(Cli("mode", typesJson, "table").Contains(".csv"), "zblock mode table on a .json file is refused");
var cliTabs = Cli("tabs");
Check(cliTabs.Contains("data.json  [markdown]") && cliTabs.Contains("keep.md  [markdown]"), "zblock tabs shows the mode");
var cliLog = W("types", "cli.log");
File.WriteAllText(cliLog, "line\n");
var co = Cli("open", "--mode", "markdown", cliLog);
Check(co.StartsWith("opened") && co.Contains("[markdown]"), "zblock open --mode markdown: " + co);
Check(Cli("help").Contains("zblock mode [tab]"), "zblock help names zblock mode");

// CLI parity with the MCP tools: agents use zblock.
string CliIn(byte[] input, params string[] a)
{
    var psi = new ProcessStartInfo(Path.Combine(cliDir, "zblock.exe")) { RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
    psi.Environment["ZETTELBLOCK_INSTANCE"] = "dev";
    psi.Environment["ZETTELBLOCK_APP_DIR"] = appDir;
    foreach (var x in a) psi.ArgumentList.Add(x);
    using var p = Process.Start(psi)!;
    var stdout = p.StandardOutput.ReadToEndAsync();
    var stderr = p.StandardError.ReadToEndAsync();
    p.StandardInput.BaseStream.Write(input);
    p.StandardInput.Close();
    p.WaitForExit();
    return (stdout.Result + stderr.Result).Trim();
}
{
    Directory.CreateDirectory(W("cli"));
    var doc = W("cli", "edit.md");
    File.WriteAllText(doc, "# Title\n\n## Part one\nalpha\n\n## Part two\nbeta\nbeta\n");
    Cli("open", doc);
    string ReadDoc() => JsonNode.Parse(Cli("read", doc, "--json"))!["text"]!.GetValue<string>();

    var outline = Cli("outline", doc);
    Check(outline.Contains("3  ## Part one") && outline.Contains("6  ## Part two"), "zblock outline lists the headings with lines: " + outline.ReplaceLineEndings(" | "));
    Check(((JsonArray)JsonNode.Parse(Cli("outline", doc, "--json"))!["headings"]!).Count == 3, "zblock outline --json");

    Check(Cli("select", doc, "3:1", "3:4").StartsWith("selected 3:1 to 3:4"), "zblock select a range");
    var sel = JsonNode.Parse(Cli("selection", doc, "--json"))!;
    Check(sel["anchor"]!["line"]!.GetValue<int>() == 3 && sel["head"]!["column"]!.GetValue<int>() == 4 && sel["text"]!.GetValue<string>() == "## ",
        "zblock selection --json gives anchor, head, and the text: " + sel.ToJsonString());
    Check(Cli("scroll", doc, "--heading", "Part two") == "scrolled to line 6", "zblock scroll --heading");
    Check(Cli("scroll", doc, "--line", "2") == "scrolled to line 2", "zblock scroll --line");
    Check(Cli("scroll", doc).Contains("--line"), "zblock scroll without a target is refused");

    // replace: the old text in a CRLF file, the new text with a BOM, unicode, quotes, backticks, backslashes.
    var oldFile = W("cli", "old.txt");
    var newFile = W("cli", "new.txt");
    File.WriteAllText(oldFile, "alpha\r\n\r\n## Part two");
    var special = "alpha: Größe ✓ 你好 😀 \"quotes\" 'single' `ticks` C:\\path\\x $HOME %PATH% \\n stays";
    File.WriteAllBytes(newFile, [.. Encoding.UTF8.GetPreamble(), .. Encoding.UTF8.GetBytes(special + "\r\n\r\n## Part two")]);
    var rep = Cli("replace", doc, "--old", oldFile, "--new", newFile);
    var afterReplace = ReadDoc();
    Check(rep == "replaced 1" && afterReplace.Contains(special + "\n\n## Part two") && !afterReplace.Contains('\r') && !afterReplace.Contains('\uFEFF'),
        "zblock replace from files: CRLF to LF, no BOM, unicode and special characters exact: " + rep);
    File.WriteAllText(oldFile, "no such text");
    Check(Cli("replace", doc, "--old", oldFile, "--new", newFile).Contains("not found"), "zblock replace with a missing text is an error");
    File.WriteAllText(oldFile, "beta");
    File.WriteAllText(newFile, "gamma");
    Check(Cli("replace", doc, "--old", oldFile, "--new", newFile).Contains("found 2 times"), "zblock replace with two matches needs --all");
    Check(Cli("replace", doc, "--old", oldFile, "--new", newFile, "--all") == "replaced 2" && ReadDoc().Contains("gamma\ngamma"), "zblock replace --all");
    Check(Cli("replace", doc, "--old", "-", "--new", "-").Contains("Only one"), "zblock replace refuses stdin for both texts");

    // insert and set-text through stdin.
    var tail = "\r\n- [ ] task with `code` and \"quotes\" 🎉\r\n";
    Check(CliIn(Encoding.UTF8.GetBytes(tail), "insert", doc, "--at", "end").StartsWith("inserted"), "zblock insert from stdin");
    Check(ReadDoc().EndsWith("\n- [ ] task with `code` and \"quotes\" 🎉\n"), "insert from stdin: CRLF to LF, unicode exact");
    Check(CliIn(Encoding.UTF8.GetBytes(">> "), "insert", doc, "--at", "1:1").StartsWith("inserted") && ReadDoc().StartsWith(">> # Title"), "zblock insert --at line:column");
    var large = new StringBuilder();
    for (var i = 0; large.Length < 300_000; i++) large.Append("Line ").Append(i).Append(": Ünïcödé text with `ticks` and \\backslashes\\.\n");
    var setResult = CliIn([.. Encoding.UTF8.GetPreamble(), .. Encoding.UTF8.GetBytes(large.ToString().Replace("\n", "\r\n"))], "set-text", doc);
    Check(setResult.StartsWith("set the text") && ReadDoc() == large.ToString(), $"zblock set-text from stdin with {large.Length} characters, a BOM, and CRLF");
    Check(Cli("focus", doc).StartsWith("focused"), "zblock focus");

    // Single settings.
    Check(Cli("set", "colors.links", "blue").Contains("color links    blue"), "zblock set colors.links blue");
    Check(Cli("set", "spellcheck", "off").Contains("spellcheck    off"), "zblock set spellcheck off");
    Check(Cli("set", "spellcheck.enabled", "on").Contains("spellcheck    on"), "zblock set spellcheck.enabled on");
    Check(Cli("set", "keymap.closeTab", "ctrl+alt+w").Contains("key closeTab         ctrl+alt+w"), "zblock set keymap.closeTab");
    Check(Cli("set", "keymap.closeTab", "default").Contains("key closeTab         ctrl+w"), "zblock set keymap.closeTab default");
    Check(Cli("set", "flashSeconds", "off").Contains(AgentPermissions.FlashOffMessage) && Cli("set", "flashSeconds", "3").Contains("flashSeconds  3 s"),
        "zblock set flashSeconds off is refused with the text for the user; 3 works");
    Cli("set", "flashSeconds", "5");
    Check(Cli("set", "zoom", "3").Contains("0.5 to 2.0"), "zblock set with a wrong value gives the error of the Shell");
    Check(CliIn(Encoding.UTF8.GetBytes("{\"zoom\": 1.1, \"colors\": {\"links\": null}}"), "set", "--file", "-").Contains("zoom          110 %"), "zblock set --file - with a JSON object");
    Check(Cli("set", "nonsense", "1").Contains("Unknown setting"), "zblock set with an unknown key is an error");
    await Call(Methods.UpdateSettings, new JsonObject { ["zoom"] = 1.0 });
    Cli("close", doc);

    // zblock connect: the skill only, in the temp agent home.
    var claudeSkill = Path.Combine(agentHome, ".claude", "skills", "zettelblock", "SKILL.md");
    var state = Cli("connect");
    Check(state.Contains("Claude Code") && state.Contains("found") && state.Contains("not connected"), "zblock connect without an option shows the state: " + state.ReplaceLineEndings(" | "));
    var con = Cli("connect", "--claude");
    Check(con.StartsWith("Claude Code: installed the skill at") && File.Exists(claudeSkill), "zblock connect --claude installs the skill: " + con);
    var oc = Cli("connect", "--opencode");
    var openSkill = Path.Combine(agentHome, ".config", "opencode", "skills", "zettelblock", "SKILL.md");
    Check(oc.Contains("OpenCode: installed the skill at " + openSkill) && File.Exists(openSkill) && File.Exists(claudeSkill),
        "zblock connect --opencode installs its own copy: " + oc);
    Check(Cli("connect", "--print").StartsWith("---\nname: zettelblock"), "zblock connect --print prints the skill");
    var all = JsonNode.Parse(Cli("connect", "--all", "--json")) as JsonArray;
    // The PATH of this computer can hold more agents, but the files still go to the temp home.
    Check(all is not null && all.Any(a => a!["agent"]!.ToString() == "claude")
          && all.All(a => a!["agent"]!.ToString() is "claude" or "codex" or "opencode" && a["path"]!.ToString().StartsWith(agentHome)),
        "zblock connect --all takes the agents that are found, in the temp home: " + all?.ToJsonString());
    Check(Cli("connect", "--claude", "--remove").StartsWith("Claude Code: removed") && !File.Exists(claudeSkill), "zblock connect --remove");
    Check(!File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".claude", "skills", "zettelblock", "x")), "the tests stay out of the real home");
}

// ---- MCP ----
{
    var psi = new ProcessStartInfo(Path.Combine(cliDir, "zblock.exe")) { RedirectStandardInput = true, RedirectStandardOutput = true, UseShellExecute = false };
    psi.Environment["ZETTELBLOCK_INSTANCE"] = "dev";
    psi.Environment["ZETTELBLOCK_APP_DIR"] = appDir;
    psi.ArgumentList.Add("mcp");
    using var mcp = Process.Start(psi)!;
    var stdin = mcp.StandardInput;
    stdin.AutoFlush = true;
    var id = 0;
    async Task<JsonNode> Rpc(string method, JsonObject? p = null)
    {
        var req = new JsonObject { ["jsonrpc"] = "2.0", ["id"] = ++id, ["method"] = method, ["params"] = p ?? new JsonObject() };
        await stdin.WriteLineAsync(req.ToJsonString());
        while (true)
        {
            var line = await mcp.StandardOutput.ReadLineAsync() ?? throw new Exception("mcp closed");
            var msg = JsonNode.Parse(line)!;
            if (msg["id"]?.GetValue<int>() == id) return msg;
        }
    }
    async Task<(bool IsError, string Text)> Tool(string name, JsonObject a)
    {
        var r = await Rpc("tools/call", new JsonObject { ["name"] = name, ["arguments"] = a });
        return (r["result"]!["isError"]!.GetValue<bool>(), r["result"]!["content"]![0]!["text"]!.ToString());
    }
    var init = await Rpc("initialize", new JsonObject { ["protocolVersion"] = "2025-06-18", ["capabilities"] = new JsonObject(), ["clientInfo"] = new JsonObject { ["name"] = "test", ["version"] = "1" } });
    await stdin.WriteLineAsync("""{"jsonrpc":"2.0","method":"notifications/initialized"}""");
    var list = (JsonArray)(await Rpc("tools/list"))["result"]!["tools"]!;
    var names = list.Select(t => t!["name"]!.ToString()).ToList();
    Check(names.Contains("get_settings") && names.Contains("update_settings") && names.Contains("rename_file"), "MCP lists get_settings, update_settings, rename_file");
    var setTheme = list.First(t => t!["name"]!.ToString() == "set_theme")!;
    Check(setTheme["inputSchema"]!["properties"]!["name"]!["enum"]!.AsArray().Count == 4 && setTheme["inputSchema"]!["required"]!.AsArray().Count == 0, "set_theme has an optional name with four themes");
    var upd = list.First(t => t!["name"]!.ToString() == "update_settings")!;
    var schemaKeys = upd["inputSchema"]!["properties"]!["keymap"]!["properties"]!.AsObject();
    // The Shell actions and every Editor action of the web contract (EditorChords in web/src/keys.ts),
    // so a new Editor action does not need a new number here.
    var keysTs = File.ReadAllText(Path.Combine(repo, "web", "src", "keys.ts"));
    var chordsStart = keysTs.IndexOf("export interface EditorChords {");
    var editorActions = keysTs[chordsStart..keysTs.IndexOf("\n}", chordsStart)].Split('\n')
        .Select(l => l.Trim()).Where(l => l.EndsWith(": string | null;")).Select(l => l[..l.IndexOf(':')]).ToList();
    var missing = editorActions.Where(n => !schemaKeys.ContainsKey(n)).ToList();
    Check(editorActions.Count >= 18 && missing.Count == 0 && schemaKeys.ContainsKey("undoAgentChange") && upd["inputSchema"]!["properties"]!["colors"]!["properties"]!.AsObject().Count == 7,
        $"update_settings schema has all {editorActions.Count} Editor actions of keys.ts ({schemaKeys.Count} keymap actions) and the seven colors (with flash)" + (missing.Count > 0 ? $"; missing: {string.Join(", ", missing)}" : ""));
    Check(upd["description"]!.ToString().Contains("You cannot change Agent permissions") && upd["description"]!.ToString().Contains("off by default"),
        "update_settings tells the agent what it cannot change, and that shortcuts need their permission");
    var g = await Tool("get_settings", new JsonObject());
    Check(!g.IsError && JsonNode.Parse(g.Text)?["name"]?.ToString() == "papier", "MCP get_settings");
    var up = await Tool("update_settings", new JsonObject { ["zoom"] = 1.1, ["colors"] = new JsonObject { ["headings"] = "teal" } });
    Check(!up.IsError && JsonNode.Parse(up.Text)?["zoom"]?.GetValue<double>() == 1.1 && JsonNode.Parse(up.Text)?["colors"]?["headings"]?.ToString() == "teal", "MCP update_settings");
    var mspell = await Tool("update_settings", new JsonObject { ["spellcheck"] = new JsonObject { ["languages"] = new JsonArray("en-US") }, ["showLogo"] = true });
    Check(!mspell.IsError && JsonNode.Parse(mspell.Text)?["spellcheck"]?["languages"]?.ToJsonString() == "[\"en-US\"]", "MCP update_settings spellcheck.languages");
    var mbad = await Tool("update_settings", new JsonObject { ["spellcheck"] = new JsonObject { ["languages"] = new JsonArray("qq-QQ") } });
    Check(mbad.IsError && mbad.Text.Contains("qq-QQ"), "MCP update_settings with an unsupported language is an error");
    Check(upd["inputSchema"]!["properties"]!["spellcheck"]!["properties"]!["languages"] is not null && upd["inputSchema"]!["properties"]!["showLogo"] is not null
        && upd["inputSchema"]!["properties"]!["flashSeconds"]!["enum"]!.ToJsonString() == "[0,1,2,3,5]", "update_settings schema has spellcheck, showLogo, and flashSeconds");
    var bad = await Tool("update_settings", new JsonObject { ["zoom"] = 3 });
    Check(bad.IsError, "MCP update_settings with zoom 3 is an error: " + bad.Text);
    var stt = await Tool("set_theme", new JsonObject { ["name"] = "tinte" });
    Check(!stt.IsError && stt.Text.Contains("tinte"), "MCP set_theme with name only");
    var ren = await Tool("rename_file", new JsonObject { ["path"] = W("ren", "d.md"), ["name"] = "e" });
    Check(!ren.IsError && File.Exists(W("ren", "e.md")), "MCP rename_file");
    var nt = await Tool("new_tab", new JsonObject { ["path"] = W("mcp", "from-mcp.md") });
    Check(!nt.IsError && File.Exists(W("mcp", "from-mcp.md")), "MCP new_tab with a path");
    var instructions = init["result"]?["instructions"]?.ToString() ?? "";
    Check(instructions.Contains(".csv") && instructions.Contains(".json") && instructions.Contains(".log") && instructions.Contains("not a code editor"), "MCP instructions name the file types and say Zettelblock is not a code editor");
    var svm = list.FirstOrDefault(t => t!["name"]!.ToString() == "set_view_mode");
    Check(svm?["inputSchema"]?["properties"]?["mode"]?["enum"]?.AsArray().Count == 3 && svm["inputSchema"]!["properties"]!["path"] is not null && svm["inputSchema"]!["properties"]!["tabId"] is not null,
        "MCP lists set_view_mode with mode, path, and tabId");
    var ofSchema = list.First(t => t!["name"]!.ToString() == "open_files")!["inputSchema"]!["properties"]!["mode"];
    Check(ofSchema?["enum"]?.AsArray().Count == 3, "open_files has an optional mode");
    var mcpCsv = W("types", "mcp.csv");
    File.WriteAllText(mcpCsv, "x,y\n1,2\n");
    var ofm = await Tool("open_files", new JsonObject { ["paths"] = new JsonArray(mcpCsv), ["mode"] = "plain" });
    Check(!ofm.IsError && JsonNode.Parse(ofm.Text)?["tabs"]?[0]?["mode"]?.ToString() == "plain", "MCP open_files with mode plain: " + ofm.Text);
    var svr = await Tool("set_view_mode", new JsonObject { ["path"] = mcpCsv, ["mode"] = "table" });
    Check(!svr.IsError && JsonNode.Parse(svr.Text)?["tab"]?["mode"]?.ToString() == "table", "MCP set_view_mode by path");
    var svBad = await Tool("set_view_mode", new JsonObject { ["path"] = mcpCsv, ["mode"] = "grid" });
    Check(svBad.IsError && svBad.Text.Contains("markdown, plain, or table"), "MCP set_view_mode with a bad mode is an error");
    var svJson = await Tool("set_view_mode", new JsonObject { ["path"] = typesJson, ["mode"] = "table" });
    Check(svJson.IsError && svJson.Text.Contains(".csv"), "MCP set_view_mode table on a .json file is an error");
    var svId = await Tool("set_view_mode", new JsonObject { ["tabId"] = JsonNode.Parse(svr.Text)!["tab"]!["tabId"]!.ToString(), ["mode"] = "plain" });
    Check(!svId.IsError && JsonNode.Parse(svId.Text)?["tab"]?["mode"]?.ToString() == "plain", "MCP set_view_mode by tabId");
    // Agent permissions (8.2): a tool whose action is off returns the same text as zblock, as an error result.
    await SetPermissionsFromPage(new JsonObject { ["tabs"] = false });
    var offTool = await Tool("list_tabs", new JsonObject());
    Check(offTool.IsError && offTool.Text == AgentPermissions.Message("tabs"), "MCP list_tabs with tabs off returns the permission text: " + offTool.Text);
    await SetPermissionsFromPage(new JsonObject { ["tabs"] = true });
    Check(!(await Tool("list_tabs", new JsonObject())).IsError, "MCP list_tabs works again when tabs is on");
    stdin.Close();
    mcp.WaitForExit(5000);
}

// The Settings page sets the agent permissions (8.2) with the page-only shellCall, which no pipe method can do.
async Task<JsonNode?> SetPermissionsFromPage(JsonObject switches)
{
    var script = "window.__p = undefined; window.zettelblock.shellCall('" + AgentPermissions.SetMethod + "', " + switches.ToJsonString()
                 + ").then(r => window.__p = JSON.stringify({ ok: r }), e => window.__p = JSON.stringify({ err: e.message })); 0";
    await Call("debug", new JsonObject { ["action"] = "eval", ["script"] = script });
    string? raw = null;
    await Until(async () => (raw = (await Call("debug", new JsonObject { ["action"] = "eval", ["script"] = "window.__p" }))["result"]?.GetValue<string?>()) is not null, 5000);
    return raw is null ? null : JsonNode.Parse(raw);
}

(int Exit, string Out, string Err) CliFull(params string[] a)
{
    var psi = new ProcessStartInfo(Path.Combine(cliDir, "zblock.exe")) { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
    psi.Environment["ZETTELBLOCK_INSTANCE"] = "dev";
    psi.Environment["ZETTELBLOCK_APP_DIR"] = appDir;
    foreach (var x in a) psi.ArgumentList.Add(x);
    using var p = Process.Start(psi)!;
    var o = p.StandardOutput.ReadToEnd();
    var e = p.StandardError.ReadToEnd();
    p.WaitForExit();
    return (p.ExitCode, o, e);
}

// ---- agent permissions (8.2) ----
{
    var permFile = W("perm", "p.md");
    Directory.CreateDirectory(W("perm"));
    File.WriteAllText(permFile, "# P\n\nOne line.\n");
    var pid = (await Call(Methods.Open, new JsonObject { ["paths"] = new JsonArray(permFile) }))["tabs"]![0]!["tabId"]!.ToString();
    await WaitEditor(pid);
    var mode0 = (await Call(Methods.GetSettings))["mode"]!.ToString();
    JsonObject Ed(string op, JsonObject? args = null) => new() { ["tabId"] = pid, ["op"] = op, ["args"] = args ?? new JsonObject() };
    var calls = new (string Action, string Method, Func<JsonObject> P)[]
    {
        ("tabs", Methods.ListTabs, () => new JsonObject()),
        ("read", Methods.Editor, () => Ed("read")),
        ("outline", Methods.Editor, () => Ed("outline")),
        ("selection", Methods.Editor, () => Ed("getSelection")),
        ("settings", Methods.GetSettings, () => new JsonObject()),
        ("replace", Methods.Editor, () => Ed("replace", new JsonObject { ["oldText"] = "One line.", ["newText"] = "One line." })),
        ("insert", Methods.Editor, () => Ed("insert", new JsonObject { ["text"] = "", ["at"] = "end" })),
        ("setText", Methods.Editor, () => Ed("setText", new JsonObject { ["text"] = "# P\n\nOne line.\n" })),
        ("open", Methods.Open, () => new JsonObject { ["paths"] = new JsonArray(permFile), ["focus"] = false }),
        ("arrange", Methods.Open, () => new JsonObject { ["paths"] = new JsonArray(W("perm", "beside.md")), ["create"] = true, ["focus"] = false, ["place"] = new JsonObject { ["side"] = "right", ["tabId"] = pid } }),
        ("focus", Methods.FocusTab, () => new JsonObject { ["tabId"] = pid }),
        ("scroll", Methods.Editor, () => Ed("scrollTo", new JsonObject { ["line"] = 1 })),
        ("select", Methods.Editor, () => Ed("setSelection", new JsonObject { ["anchor"] = new JsonObject { ["line"] = 1, ["column"] = 1 } })),
        ("save", Methods.Save, () => new JsonObject { ["tabId"] = pid }),
        ("close", Methods.CloseTab, () => new JsonObject { ["tabId"] = "no-such-tab" }),
        ("rename", Methods.Rename, () => new JsonObject { ["tabId"] = "no-such-tab", ["name"] = "x" }),
        ("new", Methods.New, () => new JsonObject { ["path"] = W("perm", "made-by-new.md") }),
        ("set", Methods.UpdateSettings, () => new JsonObject { ["showLogo"] = true }),
        ("keymap", Methods.UpdateSettings, () => new JsonObject { ["keymap"] = new JsonObject { ["undoAgentChange"] = "ctrl+alt+z" } }),
        ("theme", Methods.SetTheme, () => new JsonObject { ["mode"] = mode0 }),
        ("width", Methods.SetContentWidth, () => new JsonObject { ["width"] = 750 }),
        ("zoom", Methods.UpdateSettings, () => new JsonObject { ["zoom"] = 1.0 }),
        ("mode", Methods.SetViewMode, () => new JsonObject { ["tabId"] = pid, ["mode"] = "markdown" }),
        ("window", Methods.Window, () => new JsonObject { ["action"] = "show" }),
    };
    Check(calls.Select(c => c.Action).OrderBy(x => x).SequenceEqual(AgentPermissions.All.Select(a => a.Key).OrderBy(x => x)), "the test covers every agent action");
    async Task<string?> CodeOf(string method, JsonObject p)
    {
        try { await cl.CallAsync(method, p); return null; }
        catch (ControlException ex) { return ex.Code ?? "error: " + ex.Message; }
    }

    var settings0 = await Call(Methods.GetSettings);
    // The start of this test turned keyboard shortcuts on, and the other switches are on by default.
    Check(settings0[AgentPermissions.SettingsKey] is JsonObject ap && ap.Count == AgentPermissions.All.Count && ap.All(kv => kv.Value!.GetValue<bool>()),
        "getSettings shows every agent action (all on now)");

    var allOff = new JsonObject();
    foreach (var a in AgentPermissions.All) allOff[a.Key] = false;
    var offReply = await SetPermissionsFromPage(allOff);
    Check(offReply?["ok"]?[AgentPermissions.SettingsKey]?["replace"]?.GetValue<bool>() == false, "the page turns the switches off: " + offReply?.ToJsonString()[..Math.Min(120, offReply.ToJsonString().Length)]);
    foreach (var (action, method, p) in calls)
    {
        string? code = null, message = null;
        try { await cl.CallAsync(method, p()); }
        catch (ControlException ex) { code = ex.Code; message = ex.Message; }
        Check(code == AgentPermissions.ErrorCode && message == AgentPermissions.Message(action), $"{action} off: the pipe refuses {method} with permissionDenied");
    }
    Check((await cl.CallAsync(Methods.Ping)) is not null, "ping has no switch and still answers");

    // zblock: exit code 3 and the text on stderr. MCP is tested in the MCP block.
    File.WriteAllText(W("perm", "old.txt"), "One line.");
    File.WriteAllText(W("perm", "new.txt"), "One line.");
    var cliOff = CliFull("replace", pid, "--old", W("perm", "old.txt"), "--new", W("perm", "new.txt"));
    Check(cliOff.Exit == AgentPermissions.ExitCode && cliOff.Err.Trim() == "zblock: " + AgentPermissions.Message("replace"),
        $"zblock replace with replace off: exit {cliOff.Exit}, stderr \"{cliOff.Err.Trim()}\"");
    await SetPermissionsFromPage(new JsonObject { ["replace"] = true });
    var cliOn = CliFull("replace", pid, "--old", W("perm", "old.txt"), "--new", W("perm", "new.txt"));
    Check(cliOn.Exit == 0, $"zblock replace <tab> works with tabs off and replace on (resolveTab has no switch): exit {cliOn.Exit} {cliOn.Err.Trim()}");
    await SetPermissionsFromPage(new JsonObject { ["replace"] = false });
    var cliSettings = CliFull("tabs");
    Check(cliSettings.Exit == AgentPermissions.ExitCode && cliSettings.Err.Contains("'tabs' is turned off"), "zblock tabs with tabs off: exit 3");

    // The second start of the app itself is the user, not an agent: it still opens a file with open off.
    var second = W("perm", "second-start.md");
    File.WriteAllText(second, "# Second start\n");
    var psi2 = new ProcessStartInfo(exe) { UseShellExecute = false };
    psi2.Environment["ZETTELBLOCK_INSTANCE"] = "dev";
    psi2.ArgumentList.Add(second);
    using (var p2 = Process.Start(psi2)!) Check(p2.WaitForExit(15000), "the second start forwards and ends");

    // Only the user changes the switches: updateSettings refuses them from an agent and from the page.
    var allOn = new JsonObject();
    foreach (var a in AgentPermissions.All) allOn[a.Key] = true;
    var viaPipe = await Err(Methods.UpdateSettings, new JsonObject { [AgentPermissions.SettingsKey] = allOn.DeepClone() });
    Check(viaPipe is not null, "updateSettings with agentPermissions is refused through the pipe (set is off too): " + viaPipe);
    await SetPermissionsFromPage(new JsonObject { ["tabs"] = true, ["set"] = true, ["settings"] = true, ["keymap"] = true });
    Check(await TabByPath(second) is not null, "the second start opened its file while open was off");
    var viaPipe2 = await Err(Methods.UpdateSettings, new JsonObject { [AgentPermissions.SettingsKey] = allOn.DeepClone() });
    Check(viaPipe2 == AgentPermissions.OnlyInSettings, "with set on, updateSettings still refuses agentPermissions: " + viaPipe2);
    var viaCli = CliFull("set", "agentPermissions.replace", "on");
    Check(viaCli.Exit == 1 && viaCli.Err.Trim() == "zblock: " + AgentPermissions.OnlyInSettings, "zblock set agentPermissions.replace on is refused with the text for the user: " + viaCli.Err.Trim());
    // With the keyboard permission on, an agent may change every shortcut, the keys of Undo agent change too (8.2).
    Check(await Err(Methods.UpdateSettings, new JsonObject { ["keymap"] = new JsonObject { ["undoAgentChange"] = "ctrl+alt+u" } }) is null
          && (await Call(Methods.GetSettings))["keymap"]!["undoAgentChange"]!.ToString() == "ctrl+alt+u",
        "with the permission on, an agent can rebind Undo agent change");
    await Call(Methods.UpdateSettings, new JsonObject { ["keymap"] = new JsonObject { ["undoAgentChange"] = "default" } });
    // The update setting is the user's (19.4): the pipe refuses updateMode with a text the agent can pass on.
    var updViaPipe = await Err(Methods.UpdateSettings, new JsonObject { ["updateMode"] = "automatic" });
    Check(updViaPipe == AgentPermissions.UpdateModeMessage, "an agent cannot change the update setting: " + updViaPipe);
    var updViaCli = CliFull("set", "updateMode", "automatic");
    Check(updViaCli.Exit == 1 && updViaCli.Err.Trim() == "zblock: " + AgentPermissions.UpdateModeMessage, "zblock set updateMode is refused with the text for the user: " + updViaCli.Err.Trim());
    Check(await Err(Methods.UpdateSettings, new JsonObject { ["keymap"] = new JsonObject { ["find"] = "ctrl+f" } }) is null, "other keys still change through the pipe");
    var pageKey = "window.__k = undefined; window.zettelblock.shellCall('updateSettings', { keymap: { agentHistory: 'ctrl+alt+h' } }).then(r => window.__k = r.keymap.agentHistory, e => window.__k = 'error: ' + e.message); 0";
    await Call("debug", new JsonObject { ["action"] = "eval", ["script"] = pageKey });
    string? pageKeyResult = null;
    await Until(async () => (pageKeyResult = (await Call("debug", new JsonObject { ["action"] = "eval", ["script"] = "window.__k" }))["result"]?.GetValue<string?>()) is not null, 5000);
    Check(pageKeyResult == "ctrl+alt+h", "the Settings page can rebind Agent history: " + pageKeyResult);
    var resetKey = "window.zettelblock.shellCall('updateSettings', { keymap: { agentHistory: 'default' } }); 0";
    await Call("debug", new JsonObject { ["action"] = "eval", ["script"] = resetKey });
    var pageUpdate = "window.__q = undefined; window.zettelblock.shellCall('updateSettings', { agentPermissions: { replace: true } }).then(() => window.__q = 'ok', e => window.__q = e.message); 0";
    await Call("debug", new JsonObject { ["action"] = "eval", ["script"] = pageUpdate });
    string? pageErr = null;
    await Until(async () => (pageErr = (await Call("debug", new JsonObject { ["action"] = "eval", ["script"] = "window.__q" }))["result"]?.GetValue<string?>()) is not null, 5000);
    Check(pageErr == AgentPermissions.OnlyInSettings, "the page's updateSettings refuses agentPermissions too: " + pageErr);
    var badKey = await SetPermissionsFromPage(new JsonObject { ["fly"] = false });
    Check(badKey?["err"]?.ToString().Contains("Unknown agent action") == true, "setAgentPermissions refuses an unknown action");
    Check(!(await Call(Methods.GetSettings))[AgentPermissions.SettingsKey]!["replace"]!.GetValue<bool>(), "replace is still off after the refused changes");

    // All on again: no call gets permissionDenied (other errors, such as an unknown tab, are fine).
    await SetPermissionsFromPage(allOn);
    foreach (var (action, method, p) in calls)
    {
        var code = await CodeOf(method, p());
        Check(code != AgentPermissions.ErrorCode, $"{action} on: {method} runs ({code ?? "ok"})");
    }
    var savedPerm = JsonNode.Parse(File.ReadAllText(settingsFile))!;
    Check(savedPerm["agentPermissions"] is JsonObject sp && sp.Count == AgentPermissions.All.Count, "settings.json keeps the switches");
    foreach (var path in new[] { permFile, second, W("perm", "made-by-new.md") })
    {
        if (await TabByPath(path) is { } t) await Call(Methods.CloseTab, new JsonObject { ["tabId"] = t["tabId"]!.ToString() });
    }
}

// ---- an agent's open stays in the background unless it asks (7, 14.4, the Panes paragraph of 19.4) ----
{
    Directory.CreateDirectory(W("place"));
    foreach (var name in new[] { "user.md", "plain.md", "beside.md", "asked.md", "front.md" }) File.WriteAllText(W("place", name), $"# {name}\n\nText.\n");
    async Task<JsonNode?> Eval(string script) => (await Call("debug", new JsonObject { ["action"] = "eval", ["script"] = script }))["result"];
    async Task<List<string>> ShownTabs() =>
        ((JsonArray)(await Call("debug", new JsonObject { ["action"] = "posted", ["type"] = "show" }))["messages"]!).OfType<JsonObject>().Select(m => m["docId"]?.ToString() ?? "").ToList();
    // Each request of the Shell to bring the window to the front, also one that the no-focus switch of the tests stops.
    async Task<int> FrontRequests() => (await Call("debug", new JsonObject { ["action"] = "windowRequests" }))["activate"]!.GetValue<int>();
    async Task<string> ActiveTab() => (await Call(Methods.ListTabs))["activeTabId"]?.ToString() ?? "";
    // The sections above leave panes of their own, so the check counts the panes that an open adds. Each placed file
    // goes below the one before it, so the opens stay within the limit of 3 panes across.
    async Task<string> OpenAs(string name, bool focus = false, bool front = false, string? below = null)
    {
        var p = new JsonObject { ["paths"] = new JsonArray(W("place", name)) };
        if (focus) p["focus"] = true;
        if (front) p["front"] = true;
        if (below is not null) p["place"] = new JsonObject { ["side"] = "below", ["tabId"] = below };
        return (await Call(Methods.Open, p))["tabs"]![0]!["tabId"]!.ToString();
    }
    async Task<List<JsonObject>> Panes() => ((JsonArray)(await Call(Methods.ListTabs))["panes"]!).OfType<JsonObject>().ToList();

    // The user's tab, and the user's caret: the keyboard focus is in its editor.
    var userTab = await OpenAs("user.md", focus: true);
    await WaitEditor();
    await Eval("window.__zbUser = document.querySelector('.zb-view.is-active .cm-content'); window.__zbUser.focus(); 0");
    var front0 = await FrontRequests();

    var plain = await OpenAs("plain.md");
    Check(await ActiveTab() == userTab && !(await ShownTabs()).Contains(plain) && await FrontRequests() == front0,
        "a plain open stays in the background: the user's tab stays active, the file is not shown, and the window is not asked forward");

    var panesBefore = (await Panes()).Count;
    var placed = await OpenAs("beside.md", below: userTab);
    var panes = await Panes();
    Check(panes.Count == panesBefore + 1 && await ActiveTab() == userTab && panes.Any(p => p["active"]!.GetValue<bool>() && p["showingTabId"]?.ToString() == userTab),
        $"a placed open makes a pane, and the user's tab and pane stay active ({panesBefore} to {panes.Count} panes)");
    Check(!(await ShownTabs()).Contains(placed) && await FrontRequests() == front0, "the placed file is not shown, and the window is not asked forward");
    // The new pane has mounted its editor and some frames have drawn, so a focus lost on the way would show.
    await Until(async () => (await Eval($"!!document.querySelector('.zb-view[data-doc-id=\"{placed}\"] .cm-content')"))?.GetValue<bool>() == true, 3000);
    await Eval("window.__zbFrames = 0; (function next() { if (++window.__zbFrames < 5) requestAnimationFrame(next); })(); 0");
    await Until(async () => (await Eval("window.__zbFrames"))?.GetValue<double>() >= 5, 3000);
    var frames = (await Eval("window.__zbFrames"))?.GetValue<double>() ?? 0;
    var sameFocus = (await Eval("document.activeElement === window.__zbUser"))?.GetValue<bool>() == true;
    Check(sameFocus && frames >= 5, $"the keyboard focus stays in the user's editor after the new pane has drawn ({frames} frames)");

    // focus: the tab becomes the active one, and the window stays where it is.
    var asked = await OpenAs("asked.md", focus: true, below: placed);
    var shown = false;
    await Until(async () => shown = (await ShownTabs()).Contains(asked), 2000);
    Check(await ActiveTab() == asked && shown && await FrontRequests() == front0, "focus makes the tab the active one and does not ask the window forward");

    // front: the tab becomes the active one, and the window is asked forward once.
    var fronted = await OpenAs("front.md", front: true);
    shown = false;
    await Until(async () => shown = (await ShownTabs()).Contains(fronted), 2000);
    var frontAfter = await FrontRequests();
    Check(await ActiveTab() == fronted && shown && frontAfter == front0 + 1, $"front makes the tab the active one and asks the window forward once ({front0} to {frontAfter})");

    // new follows the same rule.
    var sheet = (await Call(Methods.New))["tab"]!["tabId"]!.ToString();
    Check(await ActiveTab() == fronted && !(await ShownTabs()).Contains(sheet) && await FrontRequests() == frontAfter, "a plain new stays in the background like an open");
    foreach (var tab in new[] { sheet, fronted, asked, placed, plain, userTab }) await Call(Methods.CloseTab, new JsonObject { ["tabId"] = tab });
}

// ---- view state survives a restart ----
var longFile = W("keep", "long.md");
File.WriteAllText(longFile, string.Join("\n", Enumerable.Range(1, 400).Select(i => $"Line {i} of a long file with some text.")) + "\n");
// The user's own tab: it is the active one when the window closes, as after the user's own open.
var lt = (JsonArray)(await Call(Methods.Open, new JsonObject { ["paths"] = new JsonArray(longFile), ["focus"] = true }))["tabs"]!;
var lid = lt[0]!["tabId"]!.ToString();
await Call(Methods.Editor, new JsonObject { ["tabId"] = lid, ["op"] = "scrollTo", ["args"] = new JsonObject { ["line"] = 200 } });
await Call(Methods.Editor, new JsonObject { ["tabId"] = lid, ["op"] = "setSelection", ["args"] = new JsonObject { ["anchor"] = new JsonObject { ["line"] = 210, ["column"] = 3 }, ["head"] = new JsonObject { ["line"] = 210, ["column"] = 9 } } });
Console.WriteLine("selection right after set: " + (await Call(Methods.Editor, new JsonObject { ["tabId"] = lid, ["op"] = "getSelection" })).ToJsonString());
await Task.Delay(800);
Console.WriteLine("selection after 0.8 s: " + (await Call(Methods.Editor, new JsonObject { ["tabId"] = lid, ["op"] = "getSelection" })).ToJsonString()
                  + " active element: " + (await Call("debug", new JsonObject { ["action"] = "eval", ["script"] = "document.activeElement?.className + ' focus=' + document.hasFocus()" }))["result"]);
await Task.Delay(1700);
var before = await Call(Methods.Editor, new JsonObject { ["tabId"] = lid, ["op"] = "getSelection" });
Console.WriteLine("selection before restart: " + before.ToJsonString());
await Call(Methods.UpdateSettings, new JsonObject { ["mode"] = "light", ["name"] = "blatt", ["zoom"] = 1.0, ["colors"] = new JsonObject { ["headings"] = null, ["code"] = null }, ["spellcheck"] = true });
await cl.DisposeAsync();
app.CloseMainWindow();
Check(app.WaitForExit(15000), "the dev window closes normally");
var saved = JsonNode.Parse(File.ReadAllText(settingsFile))!;
Check(saved["viewStates"]?[longFile] is JsonObject, "settings.json has the view state of the long file");

app = StartApp();
cl = await ConnectAsync();
await WaitEditor();
var restored = await TabByPath(longFile);
Check(restored is not null, "the long file is restored as a tab");
JsonNode? after = null;
await Until(async () =>
{
    after = await Call(Methods.Editor, new JsonObject { ["tabId"] = restored!["tabId"]!.ToString(), ["op"] = "getSelection" });
    return after["anchor"]?["line"]?.GetValue<int>() == 210;
}, 5000);
Console.WriteLine("selection after restart: " + after?.ToJsonString());
Check(after?["anchor"]?["line"]?.GetValue<int>() == 210 && after?["anchor"]?["column"]?.GetValue<int>() == 3 && after?["head"]?["column"]?.GetValue<int>() == 9, "the selection is restored after a restart");
Check(after?["text"]?.ToString() == before["text"]?.ToString(), "the selected text is the same");
var s2 = await Call(Methods.GetSettings);
Check(s2["name"]!.ToString() == "blatt" && s2["mode"]!.ToString() == "light", "settings persist across the restart");

await cl.DisposeAsync();
app.CloseMainWindow();
if (!app.WaitForExit(15000)) { Console.WriteLine("the dev window did not close; ending dev PID " + app.Id); app.Kill(); }
Console.WriteLine(failures == 0 ? "ALL PASS" : $"{failures} FAILED");
return failures == 0 ? 0 : 1;

static string Here([CallerFilePath] string file = "") => Path.GetDirectoryName(file)!;

/// <summary>The Windows desktop that this process runs on.</summary>
static class Desktop
{
    const int UOI_NAME = 2;

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern nint GetThreadDesktop(uint threadId);

    [System.Runtime.InteropServices.DllImport("user32.dll", EntryPoint = "GetUserObjectInformationW", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    static extern bool GetUserObjectInformation(nint obj, int index, [System.Runtime.InteropServices.Out] char[] info, int length, out int needed);

    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    static extern uint GetCurrentThreadId();

    /// <summary>The name of the desktop of this thread, for example Default, or "" when it cannot be read.</summary>
    public static string Current()
    {
        var desk = GetThreadDesktop(GetCurrentThreadId());
        var name = new char[256];
        if (desk == 0 || !GetUserObjectInformation(desk, UOI_NAME, name, name.Length * sizeof(char), out _)) return "";
        var end = Array.IndexOf(name, '\0');
        return new string(name, 0, end < 0 ? name.Length : end);
    }
}
