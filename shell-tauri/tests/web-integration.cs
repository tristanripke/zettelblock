#:project ../../tests/client/Zettelblock.TestClient.csproj
using System.Diagnostics;
using System.Text.Json.Nodes;
using Zettelblock.Protocol;

// Usage: dotnet run shell-tauri/tests/web-integration.cs -- <path of the Zettelblock program>
// On macOS and Linux, set ZB_CONTROL_CALL to the control_call example program.
// Checks of the Tauri shell (ARCHITECTURE.md 19.4): windowState, tabState,
// the window methods of shellCall, and the page rules. Instance "p4".
Environment.SetEnvironmentVariable("ZETTELBLOCK_INSTANCE", "p4");
var appExe = args[0];
var work = Path.Combine(Path.GetTempPath(), "zettelblock-tests", "phase4");
if (Directory.Exists(work)) Directory.Delete(work, true);
Directory.CreateDirectory(work);
// The work folder goes when the test ends, also after a failure (ZB_KEEP_WORK=1 keeps it).
WorkFolders.RemoveAtExit(work);
// The settings of the p4 test instance, where the app keeps them on each system, and only those. The
// first window comes from them: 800 x 600 at 40, 40, smaller than the screen of every runner. macOS
// reports a window that fills the usable screen as zoomed, and the app's first window without
// settings (1100 x 760) fills a 1024 x 768 screen, so without them the window would start zoomed and
// a maximize or a restore would change nothing to report.
var settings = SettingsFile("p4");
Directory.CreateDirectory(Path.GetDirectoryName(settings)!);
File.WriteAllText(settings, """{"window":{"left":40,"top":40,"width":800,"height":600,"maximized":false}}""");
var failures = 0;
void Check(bool ok, string what) { Console.WriteLine((ok ? "PASS " : "FAIL ") + what); if (!ok) failures++; }

string W(string name) { var p = Path.Combine(work, name); File.WriteAllText(p, "# " + name + "\n"); return p; }
var a = W("a.md"); var b = W("b.md"); var c = W("c.md");
var psi = new ProcessStartInfo(appExe) { UseShellExecute = false };
psi.Environment["ZETTELBLOCK_INSTANCE"] = "p4";
psi.ArgumentList.Add(a);
var app = Process.Start(psi)!;
// The transport: the test client of tests/client (Windows named pipe), or with ZB_CONTROL_CALL the Rust
// tool control_call, which also reaches the Unix socket of macOS and Linux.
var controlCall = Environment.GetEnvironmentVariable("ZB_CONTROL_CALL");
ControlClient? cl = null;
if (controlCall is null)
    for (var i = 0; i < 60 && cl is null; i++) cl = await ControlClient.TryConnectAsync(TimeSpan.FromMilliseconds(250));
async Task<JsonNode> ViaTool(string m, JsonObject? p)
{
    var tool = new ProcessStartInfo(controlCall!) { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
    tool.ArgumentList.Add("p4");
    tool.ArgumentList.Add(m);
    tool.ArgumentList.Add((p ?? new JsonObject()).ToJsonString());
    using var run = Process.Start(tool)!;
    var output = (await run.StandardOutput.ReadToEndAsync()).Trim();
    await run.WaitForExitAsync();
    if (output.StartsWith("ERROR ")) throw new ToolError(output[6..]);
    if (run.ExitCode != 0) throw new ToolError("control_call exit " + run.ExitCode);
    return JsonNode.Parse(output) ?? new JsonObject();
}
async Task<JsonNode> Call(string m, JsonObject? p = null) => controlCall is null ? (await cl!.CallAsync(m, p))! : await ViaTool(m, p);
async Task<string?> Err(string m, JsonObject? p = null) { try { await Call(m, p); return null; } catch (Exception e) when (e is ControlException or ToolError) { return e.Message; } }
async Task<JsonNode?> Eval(string script) => (await Call("debug", new JsonObject { ["action"] = "eval", ["script"] = script }))["result"];
async Task<JsonObject> Page(string expr)
{
    await Eval("window.__t = undefined; Promise.resolve().then(() => (" + expr + ")).then(r => window.__t = JSON.stringify({ ok: r ?? null }), e => window.__t = JSON.stringify({ err: (e.code || '') + ': ' + e.message })); 0");
    for (var i = 0; i < 100; i++)
    {
        var raw = (await Eval("window.__t"))?.GetValue<string?>();
        if (raw is not null) return JsonNode.Parse(raw)!.AsObject();
        await Task.Delay(50);
    }
    return new JsonObject { ["err"] = "timeout" };
}
async Task<List<JsonObject>> Posted(string type) =>
    ((JsonArray)(await Call("debug", new JsonObject { ["action"] = "posted", ["type"] = type }))["messages"]!).OfType<JsonObject>().ToList();
// The window state once it has settled: the system can still place the new window just after the
// start, and the Shell sends windowState on each change. Settled means no new windowState for 1 s,
// at most 10 s. Gives the last state, whether it settled, and every maximized value sent so far.
// The debug outbox keeps a fixed number of messages. This early in the run it is far from full, so
// counting its messages counts the messages sent.
async Task<(JsonObject? Last, bool Settled, string Seen)> SettledWindowState()
{
    var all = new List<JsonObject>();
    var count = -1;
    var quiet = Stopwatch.StartNew();
    var limit = Stopwatch.StartNew();
    while (limit.Elapsed < TimeSpan.FromSeconds(10))
    {
        all = await Posted("windowState");
        if (all.Count != count) { count = all.Count; quiet.Restart(); }
        else if (quiet.Elapsed >= TimeSpan.FromSeconds(1)) return (all.LastOrDefault(), true, Maximized(all));
        await Task.Delay(100);
    }
    return (all.LastOrDefault(), false, Maximized(all));
}
string Maximized(IEnumerable<JsonObject> states) => "[" + string.Join(", ", states.Select(s => s["maximized"]?.ToString() ?? "?")) + "]";
// After a window call: waits for a windowState sent after the call with maximized as want, at most
// 10 s. The Shell sends windowState only on a change, so the call must change the state for this to
// pass. Gives whether it came, and the maximized values sent after the call.
async Task<(bool Ok, string Seen)> NewMaximized(int sentBefore, bool want)
{
    var limit = Stopwatch.StartNew();
    var sent = new List<JsonObject>();
    while (limit.Elapsed < TimeSpan.FromSeconds(10))
    {
        sent = (await Posted("windowState")).Skip(sentBefore).ToList();
        if (sent.Any(s => s["maximized"]?.GetValue<bool>() == want)) return (true, Maximized(sent));
        await Task.Delay(100);
    }
    return (false, Maximized(sent));
}
for (var i = 0; i < 100; i++) { try { await Call(Methods.Editor, new JsonObject { ["op"] = "read" }); break; } catch (Exception e) when (e is ControlException or ToolError) { await Task.Delay(100); } }

try
{
    // windowState: sent at start with every field.
    var (ws, settled, startStates) = await SettledWindowState();
    Check(settled, "windowState settles after the start: " + startStates);
    string[] wsKeys = ["maximized", "fullscreen", "focused", "tiled", "titleBar", "insetLeft", "buttonLayout", "doubleClick", "accentColor", "edgeResize"];
    Check(ws is not null && wsKeys.All(k => ws.ContainsKey(k)), "windowState has all fields: " + ws?.ToJsonString());
    if (OperatingSystem.IsMacOS())
        Check(ws?["buttonLayout"]?["buttons"]?.AsArray().Count == 0 && ws?["insetLeft"]?.GetValue<int>() == 80 && ws?["titleBar"]?.ToString() == "custom" && ws?["edgeResize"]?.GetValue<bool>() == false, "windowState on macOS: no HTML buttons, insetLeft 80, custom title bar, no edge resize: " + ws?.ToJsonString());
    else
        Check(ws?["buttonLayout"]?["style"]?.ToString() == "windows" && ws?["titleBar"]?.ToString() == "custom" && ws?["edgeResize"]?.GetValue<bool>() == false, "windowState on Windows: windows buttons, custom title bar, no edge resize");
    // The first window has the size of the settings, in the page's pixels (the page stays at 100 %).
    var place = JsonNode.Parse((await Eval("JSON.stringify([window.innerWidth, window.innerHeight, window.screenX, window.screenY])"))!.GetValue<string>())!
        .AsArray().Select(n => n!.GetValue<double>()).ToArray();
    Check(Math.Abs(place[0] - 800) <= 2 && Math.Abs(place[1] - 600) <= 2, $"the first window has the size of the settings, 800 x 600: {place[0]} x {place[1]}, at {place[2]}, {place[3]}");
    Check(ws?["maximized"]?.GetValue<bool>() == false, "the window starts not maximized: " + startStates);
    var sent = (await Posted("windowState")).Count;
    await Call(Methods.Window, new JsonObject { ["action"] = "maximize" });
    var (maximized, afterMaximize) = await NewMaximized(sent, true);
    Check(maximized, "maximize sends a new windowState with maximized true: sent after the call " + afterMaximize);
    // The messages that follow the maximize (focus, a size that settles, an animation) come before the
    // count, so only a message sent after the restore counts for it.
    await SettledWindowState();
    sent = (await Posted("windowState")).Count;
    await Call(Methods.Window, new JsonObject { ["action"] = "restore" });
    var (restored, afterRestore) = await NewMaximized(sent, false);
    Check(restored, "restore sends a new windowState with maximized false: sent after the call " + afterRestore);

    // tabState: after an agent open, with TabInfo fields. The agent's files wait in the background, so
    // the user's file stays the active tab.
    await Call(Methods.Open, new JsonObject { ["paths"] = new JsonArray(b, c) });
    var ts = (await Posted("tabState")).Last();
    var tabs = ts["tabs"]!.AsArray().OfType<JsonObject>().ToList();
    Check(tabs.Count == 3 && ts["activeTabId"]?.ToString() == tabs[0]["tabId"]?.ToString() && tabs.All(t => t.ContainsKey("mode") && t.ContainsKey("deletedOnDisk")), "tabState after an agent open: three tabs, the user's file still active, TabInfo fields");
    string Id(int i) => tabs[i]["tabId"]!.ToString();
    var countBefore = (await Posted("tabState")).Count;
    await Call(Methods.ListTabs);
    Check((await Posted("tabState")).Count == countBefore, "no tabState without a change");

    // tabOrder from the page: a new order and a new active tab, one of the agent's background files.
    var showsBefore = (await Posted("show")).Count;
    var order = await Page($"window.zettelblock.shellCall('tabOrder', {{ order: ['{Id(2)}', '{Id(0)}', '{Id(1)}'], activeTabId: '{Id(2)}' }})");
    var listed = (await Call(Methods.ListTabs))["tabs"]!.AsArray().Select(t => t!["tabId"]!.ToString()).ToList();
    Check(order.ContainsKey("ok") && listed.SequenceEqual([Id(2), Id(0), Id(1)]) && (await Call(Methods.ListTabs))["activeTabId"]!.ToString() == Id(2), "tabOrder reorders and activates: " + order.ToJsonString());
    var shows = await Posted("show");
    Check(shows.Count > showsBefore && shows.Last()["docId"]?.ToString() == Id(2), "tabOrder with a new active tab sends show");

    // closeTab, reopenClosedTab, closeOtherTabs from the page.
    var closed = await Page($"window.zettelblock.shellCall('closeTab', {{ tabId: '{Id(1)}' }})");
    Check(closed["ok"]?["ok"]?.GetValue<bool>() == true && (await Call(Methods.ListTabs))["tabs"]!.AsArray().Count == 2, "the page closes a tab: " + closed.ToJsonString());
    var reopened = await Page("window.zettelblock.shellCall('reopenClosedTab', {})");
    Check(reopened["ok"]?["tab"]?["path"]?.ToString() == b, "reopenClosedTab gives the tab back: " + reopened.ToJsonString());
    var keep = (await Call(Methods.ListTabs))["activeTabId"]!.ToString();
    await Page($"window.zettelblock.shellCall('closeOtherTabs', {{ tabId: '{keep}' }})");
    var left = (await Call(Methods.ListTabs))["tabs"]!.AsArray();
    Check(left.Count == 1 && left[0]!["tabId"]!.ToString() == keep, "closeOtherTabs keeps only the one tab");

    // Page rules: no paths of the page's choice, no agent methods.
    var noOpen = await Page($"window.zettelblock.shellCall('open', {{ paths: [{JsonValue.Create(Path.Combine(work, "x.md")).ToJsonString()}], create: true }})");
    Check(noOpen["err"]?.ToString().Contains("does not take open") == true && !File.Exists(Path.Combine(work, "x.md")), "the page cannot open or create files");
    var noNewPath = await Page($"window.zettelblock.shellCall('new', {{ path: {JsonValue.Create(Path.Combine(work, "y.md")).ToJsonString()} }})");
    Check(noNewPath["err"]?.ToString().Contains("does not take new with a path") == true && !File.Exists(Path.Combine(work, "y.md")), "the page cannot make a file at a path");
    var noList = await Page("window.zettelblock.shellCall('listTabs', {})");
    Check(noList["err"]?.ToString().Contains("does not take listTabs") == true, "the page cannot call listTabs");
    var mode = await Page($"window.zettelblock.shellCall('setViewMode', {{ tabId: '{keep}', mode: 'plain' }})");
    Check(mode["ok"]?["tab"]?["mode"]?.ToString() == "plain", "the page can switch the view mode: " + mode.ToJsonString());
    Check((await Posted("tabState")).Last()["tabs"]![0]!["mode"]?.ToString() == "plain", "a mode switch sends tabState");

    // Settings keys of 19.4.
    var updRefusal = await Err(Methods.UpdateSettings, new JsonObject { ["updateMode"] = "automatic" });
    Check(updRefusal == AgentPermissions.UpdateModeMessage, "the control channel refuses updateMode with the text for the user: " + updRefusal);
    // Manual: Notify and Automatic would check the real update server at once (18.8).
    var um = await Page("window.zettelblock.shellCall('updateSettings', { updateMode: 'manual' })");
    Check(um["ok"]?["updateMode"]?.ToString() == "manual" && (await Call(Methods.GetSettings))["updateMode"]?.ToString() == "manual", "the page sets updateMode: " + um.ToJsonString());
    Check((await Posted("updateState")).Last()["mode"]?.ToString() == "manual", "updateState follows the mode");
    var bad = await Page("window.zettelblock.shellCall('updateSettings', { updateMode: 'often' })");
    Check(bad["err"] is not null, "a bad updateMode is an error");
    await Call(Methods.UpdateSettings, new JsonObject { ["systemTitleBar"] = true });
    Check((await Call(Methods.GetSettings))["systemTitleBar"]?.GetValue<bool>() == true, "systemTitleBar is a setting");
    // No network: a debug build cannot install, so download is refused at once (updater.rs).
    var upd = await Page("window.zettelblock.shellCall('updateCommand', { action: 'download' })");
    Check(upd["err"]?.ToString().Contains("cannot install updates itself") == true, "updateCommand answers; a debug build does not install: " + upd.ToJsonString());
    Check((await Posted("updateState")).Last()["canInstall"]?.GetValue<bool>() == false, "updateState: a debug build has canInstall false");
    var clip = await Page("window.zettelblock.shellCall('clipboardRead', {})");
    Check(clip["ok"]?["text"] is not null, "clipboardRead gives text: " + clip.ToJsonString());

    // Web dialogs (19.6, W4): closing an untitled tab with text asks unsavedClose.
    await Call(Methods.UpdateSettings, new JsonObject { ["newSheet"] = new JsonObject { ["location"] = "ask" } });
    var untitled = (await Call(Methods.New))["tab"]!["tabId"]!.ToString();
    await Call(Methods.Editor, new JsonObject { ["tabId"] = untitled, ["op"] = "setText", ["args"] = new JsonObject { ["text"] = "unsaved words\n" } });
    async Task<JsonObject> CloseAndAnswer(string choice, string? tabId = null)
    {
        tabId ??= untitled;
        var before = (await Posted("dialog")).Count;
        await Eval($"window.__c = undefined; window.zettelblock.shellCall('closeTab', {{ tabId: '{tabId}' }}).then(r => window.__c = JSON.stringify(r), e => window.__c = 'err ' + e.message); 0");
        JsonObject? dialog = null;
        for (var i = 0; i < 100 && dialog is null; i++)
        {
            var list = await Posted("dialog");
            if (list.Count > before) dialog = list.Last(); else await Task.Delay(50);
        }
        if (dialog is null) return new JsonObject { ["noDialog"] = true };
        await Call("debug", new JsonObject { ["action"] = "postFromEditor", ["message"] = new JsonObject { ["type"] = "dialogResult", ["dialogId"] = dialog["dialogId"]!.ToString(), ["choice"] = choice } });
        for (var i = 0; i < 100; i++)
        {
            var raw = (await Eval("window.__c"))?.GetValue<string?>();
            if (raw is not null) return new JsonObject { ["dialog"] = dialog.DeepClone(), ["reply"] = raw };
            await Task.Delay(50);
        }
        return new JsonObject { ["dialog"] = dialog.DeepClone(), ["reply"] = "timeout" };
    }
    var cancelled = await CloseAndAnswer("cancel");
    Check(cancelled["dialog"]?["kind"]?.ToString() == "unsavedClose" && cancelled["dialog"]?["name"]?.ToString() == "Untitled", "closing an untitled tab with text asks unsavedClose: " + cancelled.ToJsonString());
    Check(cancelled["reply"]?.ToString().Contains("false") == true && (await Call(Methods.ListTabs))["tabs"]!.AsArray().Any(t => t!["tabId"]!.ToString() == untitled), "Cancel keeps the tab");
    var discarded = await CloseAndAnswer("discard");
    Check(discarded["reply"]?.ToString().Contains("true") == true && !(await Call(Methods.ListTabs))["tabs"]!.AsArray().Any(t => t!["tabId"]!.ToString() == untitled), "Don't save closes the tab");

    // deletedOnDisk: a tab whose file went away asks before it closes. Save writes it again.
    async Task<bool> HasTab(string id) => (await Call(Methods.ListTabs))["tabs"]!.AsArray().Any(t => t!["tabId"]!.ToString() == id);
    var gone = W("gone.md");
    var goneTab = (await Call(Methods.Open, new JsonObject { ["paths"] = new JsonArray(gone), ["focus"] = true }))["tabs"]![0]!["tabId"]!.ToString();
    await Call(Methods.Editor, new JsonObject { ["tabId"] = goneTab, ["op"] = "setText", ["args"] = new JsonObject { ["text"] = "kept words\n" } });
    await Task.Delay(800);
    File.Delete(gone);
    var marked = false;
    for (var i = 0; i < 60 && !marked; i++)
    {
        marked = (await Call(Methods.ListTabs))["tabs"]!.AsArray().Any(t => t!["tabId"]!.ToString() == goneTab && t["deletedOnDisk"]?.GetValue<bool>() == true);
        if (!marked) await Task.Delay(100);
    }
    Check(marked, "the tab shows deletedOnDisk after the file went away");
    var goneCancel = await CloseAndAnswer("cancel", goneTab);
    Check(goneCancel["dialog"]?["kind"]?.ToString() == "deletedOnDisk" && goneCancel["dialog"]?["name"]?.ToString() == "gone.md" && await HasTab(goneTab), "closing it asks deletedOnDisk, and Cancel keeps the tab: " + goneCancel.ToJsonString());
    var goneSave = await CloseAndAnswer("save", goneTab);
    Check(goneSave["reply"]?.ToString().Contains("true") == true && !await HasTab(goneTab) && File.Exists(gone) && File.ReadAllText(gone).Contains("kept words"), "Save writes the file again and closes the tab");

    // saveFailed: a write that fails asks to save somewhere else. Don't save closes the tab.
    var locked = W("locked.md");
    var lockedTab = (await Call(Methods.Open, new JsonObject { ["paths"] = new JsonArray(locked), ["focus"] = true }))["tabs"]![0]!["tabId"]!.ToString();
    File.SetAttributes(locked, FileAttributes.ReadOnly);
    try
    {
        await Call(Methods.Editor, new JsonObject { ["tabId"] = lockedTab, ["op"] = "setText", ["args"] = new JsonObject { ["text"] = "words that cannot be written\n" } });
        var failCancel = await CloseAndAnswer("cancel", lockedTab);
        Check(failCancel["dialog"]?["kind"]?.ToString() == "saveFailed" && failCancel["dialog"]?["path"]?.ToString() == locked && !string.IsNullOrEmpty(failCancel["dialog"]?["error"]?.ToString()) && await HasTab(lockedTab), "a failed write asks saveFailed with the path and the error, and Cancel keeps the tab: " + failCancel.ToJsonString());
        var failDiscard = await CloseAndAnswer("discard", lockedTab);
        Check(failDiscard["reply"]?.ToString().Contains("true") == true && !await HasTab(lockedTab) && File.ReadAllText(locked) == "# locked.md\n", "Don't save closes the tab and leaves the file as it was");
    }
    finally
    {
        File.SetAttributes(locked, FileAttributes.Normal);
    }
}
finally
{
    try { app.Kill(); } catch { }
    try { app.WaitForExit(10000); File.Delete(settings); } catch { }
}
Console.WriteLine(failures == 0 ? "ALL PASS" : $"{failures} FAILED");
return failures == 0 ? 0 : 1;

// The settings file of a test instance, where the app keeps it: %APPDATA%\Zettelblock-<name> on
// Windows, ~/Library/Application Support/Zettelblock-<name> on macOS, and zettelblock-<name> in
// XDG_CONFIG_HOME or ~/.config on Linux.
static string SettingsFile(string instance)
{
    var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    string folder;
    if (OperatingSystem.IsWindows())
        folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Zettelblock-" + instance);
    else if (OperatingSystem.IsMacOS())
        folder = Path.Combine(home, "Library", "Application Support", "Zettelblock-" + instance);
    else
    {
        var config = Environment.GetEnvironmentVariable("XDG_CONFIG_HOME");
        folder = Path.Combine(string.IsNullOrEmpty(config) ? Path.Combine(home, ".config") : config, "zettelblock-" + instance);
    }
    return Path.Combine(folder, "settings.json");
}

/// An error answer of the control_call tool.
sealed class ToolError(string message) : Exception(message);
