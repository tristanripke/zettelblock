#:project ../../tests/client/Zettelblock.TestClient.csproj
using System.Diagnostics;
using System.Text;
using System.Text.Json.Nodes;
using Zettelblock.Protocol;

// The macOS checks of the Tauri shell, run on a Mac (.github/workflows/macos-check.yml).
// Usage: dotnet run shell-tauri/tests/mac-check.cs -- <program> <control_call> [<out folder>] [<Zettelblock.app>]
// - program: the Zettelblock program (ignored when a bundle is given: then the
//   program inside the bundle runs, so Apple Events reach it).
// - control_call: the Rust example that sends one control request (pipe or socket).
// - out folder: the app log and the screenshots go there.
// The checks that need macOS print SKIP on other systems, so the script also runs on Windows.

var mac = OperatingSystem.IsMacOS();
var tool = Path.GetFullPath(args[1]);
var outDir = Path.GetFullPath(args.Length > 2 ? args[2] : "mac-check-out");
var bundle = args.Length > 3 && args[3] != "" ? Path.GetFullPath(args[3]) : null;
var program = bundle is null ? Path.GetFullPath(args[0]) : Directory.GetFiles(Path.Combine(bundle, "Contents", "MacOS")).Single();
// An instance name of its own for each run: a killed app can keep its web data folder busy.
var instance = "mc" + Environment.ProcessId;
Directory.CreateDirectory(outDir);
var work = Path.Combine(Path.GetTempPath(), "zettelblock-tests", instance);
Directory.CreateDirectory(work);
// The work folder goes when the test ends, also after a failure (ZB_KEEP_WORK=1 keeps it).
WorkFolders.RemoveAtExit(work);
string W(string name) { var p = Path.Combine(work, name); File.WriteAllText(p, "# " + name + "\n\nText.\n"); return p; }
var a = W("a.md"); var b = W("b.md"); var c = W("c.md"); var d = W("d.md");

var failures = 0;
void Check(bool ok, string what) { Console.WriteLine((ok ? "PASS " : "FAIL ") + what); if (!ok) failures++; }
void Skip(string what) => Console.WriteLine("SKIP " + what);
string P(string key) => (mac ? "cmd+" : "ctrl+") + key;

async Task<(int code, string output)> Run(string file, params string[] arguments)
{
    var psi = new ProcessStartInfo(file) { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
    foreach (var x in arguments) psi.ArgumentList.Add(x);
    using var p = Process.Start(psi)!;
    var output = await p.StandardOutput.ReadToEndAsync();
    var error = await p.StandardError.ReadToEndAsync();
    await p.WaitForExitAsync();
    return (p.ExitCode, (output + error).Trim());
}

async Task<JsonNode?> CallAt(string inst, string method, JsonObject? p = null)
{
    var (code, output) = await Run(tool, inst, method, (p ?? new JsonObject()).ToJsonString());
    if (code != 0 || output.StartsWith("ERROR ")) throw new ToolError(output);
    return JsonNode.Parse(output);
}
Task<JsonNode?> Call(string method, JsonObject? p = null) => CallAt(instance, method, p);
async Task<JsonNode?> Debug(JsonObject p) => await Call("debug", p);
async Task<JsonNode?> Eval(string script) => (await Debug(new JsonObject { ["action"] = "eval", ["script"] = script }))?["result"];
async Task<List<JsonObject>> Posted(string type) =>
    ((JsonArray)(await Debug(new JsonObject { ["action"] = "posted", ["type"] = type }))!["messages"]!).OfType<JsonObject>().ToList();
async Task<JsonObject> Page(string expr)
{
    await Eval("window.__t = undefined; Promise.resolve().then(() => (" + expr + ")).then(r => window.__t = JSON.stringify({ ok: r ?? null }), e => window.__t = JSON.stringify({ err: e.message })); 0");
    for (var i = 0; i < 100; i++)
    {
        var raw = (await Eval("window.__t"))?.GetValue<string?>();
        if (raw is not null) return JsonNode.Parse(raw)!.AsObject();
        await Task.Delay(50);
    }
    return new JsonObject { ["err"] = "timeout" };
}
async Task<bool> WaitReady(string inst, int seconds)
{
    var until = DateTime.UtcNow.AddSeconds(seconds);
    while (DateTime.UtcNow < until)
    {
        try { await CallAt(inst, "editor", new JsonObject { ["op"] = "read" }); return true; } catch (ToolError) { await Task.Delay(300); }
    }
    return false;
}
// File names, not paths: on macOS $TMPDIR is under a symlink (/var is /private/var),
// so the path of an Apple Event can differ from ours. The names are unique.
async Task<List<string>> TabPaths(string inst) =>
    (await CallAt(inst, "listTabs"))!["tabs"]!.AsArray().Select(t => Path.GetFileName(t!["path"]?.ToString() ?? "")).ToList();
string N(string path) => Path.GetFileName(path);
async Task<bool> WaitFor(Func<Task<bool>> condition, int seconds)
{
    var until = DateTime.UtcNow.AddSeconds(seconds);
    while (DateTime.UtcNow < until)
    {
        try { if (await condition()) return true; } catch (ToolError) { }
        await Task.Delay(300);
    }
    return false;
}
async Task Shot(string name)
{
    if (!mac) return;
    var (code, output) = await Run("screencapture", "-x", Path.Combine(outDir, name + ".png"));
    Console.WriteLine($"INFO screenshot {name}: exit {code} {output}");
}

// ---- Start the app ----
var log = new StringBuilder();
var psi = new ProcessStartInfo(program) { UseShellExecute = false, RedirectStandardError = true, RedirectStandardOutput = true };
psi.Environment["ZETTELBLOCK_INSTANCE"] = instance;
psi.ArgumentList.Add(a);
var app = Process.Start(psi)!;
app.ErrorDataReceived += (_, e) => { if (e.Data is not null) lock (log) log.AppendLine(e.Data); };
app.OutputDataReceived += (_, e) => { if (e.Data is not null) lock (log) log.AppendLine(e.Data); };
app.BeginErrorReadLine();
app.BeginOutputReadLine();
Console.WriteLine($"INFO program {program}, instance {instance}, macOS {mac}, bundle {bundle ?? "none"}");

try
{
    Check(await WaitReady(instance, 60), "the app starts and the editor answers");
    await Call("window", new JsonObject { ["action"] = "activate" });
    await Task.Delay(1500);

    // ---- Menu bar ----
    var menu = (await Debug(new JsonObject { ["action"] = "menuCheck" }))!;
    // Six menus since the Format menu (menu_bar.rs): Zettelblock, File, Edit, Format, View, Window.
    var menuNames = menu["menus"]?.AsArray().Select(m => m?["menu"]?.ToString()).ToArray() ?? [];
    Check(menu["ok"]?.GetValue<bool>() == true && menuNames.SequenceEqual(new[] { "Zettelblock", "File", "Edit", "Format", "View", "Window" }) && menu["bad"]?.AsArray().Count == 0, "the menu bar builds: 6 menus in order, every accelerator parses: " + menu.ToJsonString());
    string logNow() { lock (log) return log.ToString(); }
    Check(!logNow().Contains("Cannot show the menu bar") && !logNow().Contains("Cannot build the menu bar") && !logNow().Contains("Menu item without a key"), "the log has no menu bar error");

    // ---- Keymap ----
    var keymap = (await Posted("keymap")).LastOrDefault();
    var forward = keymap?["forward"]?.AsArray().Select(x => x!.ToString()).ToList() ?? [];
    var tabs19 = Enumerable.Range(1, 9).Select(n => P(n.ToString())).ToList();
    Check(forward.Contains(P("w")) && forward.Contains(P("s")) && tabs19.All(forward.Contains) && forward.Contains("ctrl+tab"), $"the keymap of the platform: {P("w")}, {P("1")} to {P("9")}, ctrl+tab: " + string.Join(" ", forward));

    // ---- A menu action reaches the page ----
    var before = (await Posted("command")).Count;
    await Debug(new JsonObject { ["action"] = "runAction", ["name"] = "find" });
    var commands = await Posted("command");
    Check(commands.Count > before && commands.Last()["action"]?.ToString() == "find", "the menu action find reaches the page as command find");

    // ---- windowState on macOS ----
    var ws = (await Posted("windowState")).LastOrDefault();
    if (mac)
        Check(ws?["buttonLayout"]?["buttons"]?.AsArray().Count == 0 && ws?["insetLeft"]?.GetValue<int>() == 80 && ws?["titleBar"]?.ToString() == "custom", "windowState on macOS: no HTML buttons, insetLeft 80: " + ws?.ToJsonString());
    else
        Skip("windowState on macOS");

    if (mac)
    {
        for (var cycle = 1; cycle <= 2; cycle++)
        {
            await Debug(new JsonObject { ["action"] = "setFullscreen", ["on"] = true });
            Check(await WaitFor(async () =>
            {
                var state = (await Posted("windowState")).LastOrDefault();
                return state?["fullscreen"]?.GetValue<bool>() == true && state?["insetLeft"]?.GetValue<int>() == 0;
            }, 15), $"full-screen entry {cycle} releases the native control inset");
            Check(await WaitFor(async () => (await Eval("innerWidth === screen.width"))?.GetValue<bool>() == true, 15),
                $"full-screen entry {cycle} reaches the screen width");
            await Task.Delay(1000);
            var stateCount = (await Posted("windowState")).Count;
            await Debug(new JsonObject { ["action"] = "setFullscreen", ["on"] = false });
            Check(await WaitFor(async () => (await Posted("windowState")).LastOrDefault()?["fullscreen"]?.GetValue<bool>() == false, 15),
                $"full-screen exit {cycle} completes");
            var transition = (await Posted("windowState")).Skip(stateCount).ToList();
            Check(transition.FirstOrDefault()?["insetLeft"]?.GetValue<int>() == 80,
                $"full-screen exit {cycle} reserves space in its first state");
            Check((await Eval("document.querySelector('.zb-inset')?.offsetWidth"))?.GetValue<int>() == 80,
                $"full-screen exit {cycle} keeps the inset in the page");
        }
    }
    else Skip("native full-screen transitions");

    // ---- Spell check ----
    var info = await Page("window.zettelblock.shellCall('spellInfo', {})");
    var supported = info["ok"]?["supported"]?.AsArray().Select(x => x!["tag"]!.ToString()).ToList() ?? [];
    Check(supported.Count > 0, $"spellInfo lists {supported.Count} languages: " + string.Join(" ", supported.Take(12)));
    var langsReady = await WaitFor(async () => ((await Call("getSettings"))!["spellcheck"]?["languages"]?.AsArray().Count ?? 0) > 0, 20);
    var languages = (await Call("getSettings"))!["spellcheck"]?["languages"]?.ToJsonString();
    Check(langsReady, "default spell languages are set: " + languages);
    const string text = "The höuse 😀 is xqzvbt and housse.";
    var start = text.IndexOf("xqzvbt", StringComparison.Ordinal); // UTF-16, as the editor counts
    async Task<JsonArray?> SpellErrors(string reqId, string chunk)
    {
        await Debug(new JsonObject { ["action"] = "postFromEditor", ["message"] = new JsonObject { ["type"] = "spell", ["reqId"] = reqId, ["chunks"] = new JsonArray(new JsonObject { ["id"] = "c1", ["text"] = chunk }) } });
        JsonArray? errors = null;
        await WaitFor(async () =>
        {
            var r = (await Posted("spellResult")).LastOrDefault(m => m["reqId"]?.ToString() == reqId);
            errors = r?["results"]?[0]?["errors"]?.AsArray();
            return errors is not null;
        }, 15);
        return errors;
    }
    bool Has(JsonArray? errors, int s, int l) => errors?.Any(e => e!["start"]!.GetValue<int>() == s && e["length"]!.GetValue<int>() == l) == true;
    var errors1 = await SpellErrors("q1", text);
    Check(Has(errors1, start, 6), $"a check finds xqzvbt at the UTF-16 offset {start} after an emoji: " + errors1?.ToJsonString());
    await Debug(new JsonObject { ["action"] = "postFromEditor", ["message"] = new JsonObject { ["type"] = "spellSuggest", ["reqId"] = "q2", ["word"] = "housse" } });
    JsonArray? suggestions = null;
    await WaitFor(async () => (suggestions = (await Posted("spellSuggestResult")).LastOrDefault(m => m["reqId"]?.ToString() == "q2")?["suggestions"]?.AsArray()) is not null, 15);
    Check(suggestions?.Count > 0, "suggestions for housse: " + suggestions?.ToJsonString());
    await Debug(new JsonObject { ["action"] = "postFromEditor", ["message"] = new JsonObject { ["type"] = "spellAdd", ["word"] = "xqzvbt" } });
    await Task.Delay(500);
    var errors3 = await SpellErrors("q3", "is xqzvbt");
    Check(errors3 is not null && !Has(errors3, 3, 6), "a word of the personal list is no error: " + errors3?.ToJsonString());

    // ---- Theme and screenshots ----
    if (mac)
    {
        await Call("setTheme", new JsonObject { ["mode"] = "dark" });
        await Task.Delay(1500);
        await Shot("window-dark");
        await Call("setTheme", new JsonObject { ["mode"] = "light" });
        await Task.Delay(1500);
        await Shot("window-light");
        await Call("setTheme", new JsonObject { ["mode"] = "system" });
        Check((await Posted("theme")).Count >= 3, "setTheme dark, light, and system send theme messages");
    }
    else Skip("theme screenshots");

    // ---- The socket folder ----
    if (mac)
    {
        var folder = Path.Combine(Environment.GetEnvironmentVariable("TMPDIR") ?? "/tmp", "zettelblock");
        var mode = File.GetUnixFileMode(folder);
        Check(mode == (UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute), $"the socket folder {folder} has mode 0700: {mode}");
    }
    else Skip("the socket folder mode");

    // ---- Second start ----
    var second = new ProcessStartInfo(program) { UseShellExecute = false, RedirectStandardError = true, RedirectStandardOutput = true };
    second.Environment["ZETTELBLOCK_INSTANCE"] = instance;
    second.ArgumentList.Add(b);
    using (var s = Process.Start(second)!)
    {
        var exited = s.WaitForExit(20000);
        Check(exited && s.ExitCode == 0, "a second start exits with 0");
        if (!exited) s.Kill();
    }
    Check(await WaitFor(async () => (await TabPaths(instance)).Contains(N(b)), 10), "the running app opened the file of the second start");

    // ---- The bundle: Info.plist and Apple Events ----
    if (mac && bundle is not null)
    {
        var (code, json) = await Run("plutil", "-convert", "json", "-o", "-", Path.Combine(bundle, "Contents", "Info.plist"));
        var plist = code == 0 ? JsonNode.Parse(json) : null;
        var types = plist?["CFBundleDocumentTypes"]?.AsArray();
        var imported = plist?["UTImportedTypeDeclarations"]?.AsArray();
        Check(types?.Count == 10 && types.All(t => t?["LSHandlerRank"]?.ToString() == "Alternate"), $"Info.plist has 10 document types with rank Alternate: {types?.Count}");
        Check(imported?.Count == 5 && imported.Any(t => t?["UTTypeIdentifier"]?.ToString() == "net.daringfireball.markdown"), $"Info.plist has 5 imported types, including Markdown: {imported?.Count}");
        Check(plist?["CFBundleIdentifier"]?.ToString() == "app.zettelblock", "the bundle identifier is app.zettelblock: " + plist?["CFBundleIdentifier"]);

        // Finder: open -a with a file sends an Apple Event to the running app.
        var (openCode, openOut) = await Run("open", "-a", bundle, c);
        Check(openCode == 0 && await WaitFor(async () => (await TabPaths(instance)).Contains(N(c)), 15), $"open -a gives the file to the running app (Apple Events): exit {openCode} {openOut}");
        await Shot("window-files");

        // A start from Finder with a file: only that file, no untitled tab.
        app.Kill();
        await app.WaitForExitAsync();
        await Task.Delay(1500);
        var startInstance = instance + "s";
        // --stderr: the log of the app that open starts goes into the artifact.
        var (startCode, startOut) = await Run("open", "--env", "ZETTELBLOCK_INSTANCE=" + startInstance, "--stderr", Path.Combine(outDir, "start-app.log"), "-a", bundle, d);
        var ready = await WaitReady(startInstance, 60);
        var only = ready && await WaitFor(async () => (await TabPaths(startInstance)) is [var one] && one == N(d), 15);
        Check(only, $"a start from Finder shows only its file: exit {startCode} {startOut}, tabs {(ready ? string.Join(" ", await TabPaths(startInstance)) : "no app")}");
        await Run("pkill", "-f", program);
    }
    else
    {
        Skip("Info.plist of the bundle");
        Skip("Apple Events (open -a)");
        Skip("a start from Finder");
    }
}
catch (Exception e)
{
    Check(false, "the checks stopped with an error: " + e.Message);
}
finally
{
    try { if (!app.HasExited) app.Kill(); } catch { }
    lock (log) File.WriteAllText(Path.Combine(outDir, "app.log"), log.ToString());
}
Console.WriteLine(failures == 0 ? "ALL PASS" : $"{failures} FAILED");
return failures == 0 ? 0 : 1;

/// An error answer of the control_call tool, or no app.
sealed class ToolError(string message) : Exception(message);
