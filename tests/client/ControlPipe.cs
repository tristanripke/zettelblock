using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Zettelblock.Protocol;

/// <summary>Names and constants of the control pipe. See docs/ARCHITECTURE.md section 7.</summary>
public static class ControlPipe
{
    public const string Version = "1.0.0";

    /// <summary>The environment variable that selects a separate development instance.</summary>
    public const string InstanceVariable = "ZETTELBLOCK_INSTANCE";

    /// <summary>
    /// The instance name from ZETTELBLOCK_INSTANCE, or null for the normal instance.
    /// Only letters, digits, '-', and '_' stay in the name. A name with no such characters gives null.
    /// </summary>
    public static string? Instance
    {
        get
        {
            var raw = Environment.GetEnvironmentVariable(InstanceVariable);
            if (string.IsNullOrWhiteSpace(raw)) return null;
            var clean = new string(raw.Trim().Where(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_').ToArray());
            return clean.Length == 0 ? null : clean[..Math.Min(clean.Length, 32)];
        }
    }

    /// <summary>
    /// The folder name for settings, logs, and WebView2 data: "Zettelblock", or "Zettelblock-&lt;instance&gt;"
    /// when ZETTELBLOCK_INSTANCE is set. Thus a development instance does not touch the installed app.
    /// </summary>
    public static string DataFolderName => Instance is { } instance ? "Zettelblock-" + instance : "Zettelblock";

    /// <summary>
    /// The pipe name for the current Windows user: Zettelblock.Control.&lt;user&gt;, with ".&lt;instance&gt;"
    /// at the end when ZETTELBLOCK_INSTANCE is set.
    /// </summary>
    public static string Name => Instance is { } instance
        ? $"Zettelblock.Control.{Environment.UserName}.{instance}"
        : $"Zettelblock.Control.{Environment.UserName}";

    /// <summary>The pipe options for client and server. CurrentUserOnly blocks other users.</summary>
    public const PipeOptions Options = PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly;

    public static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = false,
    };

    public static readonly UTF8Encoding Utf8NoBom = new(encoderShouldEmitUTF8Identifier: false);
}

/// <summary>Method names of the control pipe.</summary>
/// <remarks>
/// Each method is one <c>public const string X = "name";</c> line, and the class ends at a line that is exactly
/// <c>}</c>. The Rust core reads these lines and checks them against its own list of methods
/// (shell-tauri/crates/zettelblock-core/src/protocol.rs).
/// </remarks>
public static class Methods
{
    public const string Ping = "ping";
    public const string Open = "open";
    public const string New = "new";
    public const string ListTabs = "listTabs";
    public const string FocusTab = "focusTab";
    public const string CloseTab = "closeTab";
    public const string Save = "save";
    public const string Editor = "editor";
    public const string SetTheme = "setTheme";
    public const string Window = "window";
    public const string SetContentWidth = "setContentWidth";
    public const string GetSettings = "getSettings";
    public const string UpdateSettings = "updateSettings";
    public const string Rename = "rename";
    public const string SetViewMode = "setViewMode";

    /// <summary>
    /// Finds the tab for one reference: {tabId} or {path} or nothing (the active tab). Returns {tabId}
    /// or {tabId: null}. zblock uses it before a command on a tab. It has no agent permission switch,
    /// because it shows no list of tabs (8.2).
    /// </summary>
    public const string ResolveTab = "resolveTab";
}

/// <summary>The view modes of a tab (ARCHITECTURE.md section 17.1).</summary>
public static class ViewModes
{
    /// <summary>Live preview of markdown.</summary>
    public const string Markdown = "markdown";

    /// <summary>The file content as it is, with no markdown styling.</summary>
    public const string Plain = "plain";

    /// <summary>A grid of the records of a CSV or TSV file.</summary>
    public const string Table = "table";

    public static readonly IReadOnlyList<string> All = [Markdown, Plain, Table];

    /// <summary>A CSV or TSV text with more characters than this shows as plain text (17.4).</summary>
    public const int TableSizeLimit = 350_000;

    public static bool IsMode(string? mode) => mode is not null && All.Contains(mode);

    /// <summary>The error text for a mode value that is not known.</summary>
    public static string UnknownModeMessage(string? mode) =>
        $"Unknown view mode \"{mode}\". Use markdown, plain, or table.";
}

/// <summary>
/// The fixed names of the settings menu (ARCHITECTURE.md section 11). The Editor owns the color values.
/// These lists let the Shell and the Cli check names before the Editor sends its palette.
/// </summary>
public static class SettingsNames
{
    /// <summary>The theme names. "blatt" is the default.</summary>
    public static readonly IReadOnlyList<string> Themes = ["blatt", "papier", "moos", "tinte"];

    public const string DefaultTheme = "blatt";

    /// <summary>The named colors that a user can give to an element.</summary>
    public static readonly IReadOnlyList<string> Colors = ["violet", "blue", "teal", "green", "amber", "orange", "red", "pink", "gray"];

    /// <summary>
    /// The elements that can have a named color, in the order of the settings menu. "flash" is the
    /// highlight on outside and agent changes (ARCHITECTURE.md 3.5), with the see-through variant.
    /// </summary>
    public static readonly IReadOnlyList<string> ColorKeys = ["links", "headings", "bold", "italic", "highlight", "code", "flash"];

    public static readonly IReadOnlyList<string> Modes = ["system", "light", "dark"];

    /// <summary>The zoom limits and the step, as factors. 1.0 is 100 %.</summary>
    public const double MinZoom = 0.5;
    public const double MaxZoom = 2.0;
    public const double ZoomStep = 0.1;

    /// <summary>The smallest text column width in px.</summary>
    public const double MinContentWidth = 400;

    /// <summary>
    /// The choices for the highlight on outside and agent changes, in seconds (ARCHITECTURE.md 3.5).
    /// 0 is off. 2 s is the default.
    /// </summary>
    public static readonly IReadOnlyList<int> FlashSeconds = [0, 1, 2, 3, 5];

    public const int DefaultFlashSeconds = 5;

    public static bool IsFlashSeconds(double seconds) => seconds == Math.Floor(seconds) && FlashSeconds.Contains((int)seconds);

    public static bool IsTheme(string? name) => name is not null && Themes.Contains(name);
    public static bool IsColor(string? name) => name is not null && Colors.Contains(name);
    public static bool IsColorKey(string? key) => key is not null && ColorKeys.Contains(key);
    public static bool IsMode(string? mode) => mode is not null && Modes.Contains(mode);

    /// <summary>Rounds a zoom factor to the nearest 10 % step. It does not clamp.</summary>
    public static double RoundZoom(double zoom) => Math.Round(zoom * 10, MidpointRounding.AwayFromZero) / 10;
}

/// <summary>Editor operation names, sent with the "editor" method. See section 6.3.</summary>
public static class EditorOps
{
    public const string Read = "read";
    public const string Replace = "replace";
    public const string Insert = "insert";
    public const string SetText = "setText";
    public const string GetSelection = "getSelection";
    public const string SetSelection = "setSelection";
    public const string ScrollTo = "scrollTo";
    public const string Outline = "outline";
    public const string Flush = "flush";
}

/// <summary>
/// An error that the app sent back for a request. Code is the "code" of the error object, for
/// example AgentPermissions.ErrorCode when a switch in Settings turns the action off.
/// </summary>
public sealed class ControlException(string message, string? code = null) : Exception(message)
{
    public string? Code { get; } = code;
}

/// <summary>Reads and writes one JSON object per line.</summary>
public sealed class JsonLineStream(Stream stream) : IDisposable
{
    private readonly StreamReader _reader = new(stream, ControlPipe.Utf8NoBom, false, 4096, leaveOpen: true);
    private readonly StreamWriter _writer = new(stream, ControlPipe.Utf8NoBom, 4096, leaveOpen: true) { AutoFlush = true, NewLine = "\n" };
    private readonly SemaphoreSlim _writeLock = new(1, 1);

    /// <summary>Returns null at the end of the stream.</summary>
    public async Task<JsonObject?> ReadAsync(CancellationToken ct = default)
    {
        while (true)
        {
            var line = await _reader.ReadLineAsync(ct).ConfigureAwait(false);
            if (line is null) return null;
            if (line.Length == 0) continue;
            return JsonNode.Parse(line) as JsonObject ?? throw new InvalidDataException("A message must be a JSON object.");
        }
    }

    public async Task WriteAsync(JsonObject message, CancellationToken ct = default)
    {
        var line = message.ToJsonString(ControlPipe.Json);
        await _writeLock.WaitAsync(ct).ConfigureAwait(false);
        try { await _writer.WriteLineAsync(line.AsMemory(), ct).ConfigureAwait(false); }
        finally { _writeLock.Release(); }
    }

    public void Dispose()
    {
        _reader.Dispose();
        _writer.Dispose();
        _writeLock.Dispose();
    }
}

/// <summary>A client connection to the running Zettelblock app.</summary>
public sealed class ControlClient : IAsyncDisposable
{
    private readonly NamedPipeClientStream _pipe;
    private readonly JsonLineStream _lines;
    private int _nextId;

    private ControlClient(NamedPipeClientStream pipe)
    {
        _pipe = pipe;
        _lines = new JsonLineStream(pipe);
    }

    /// <summary>Connects to the app. Returns null if no app answers within the timeout.</summary>
    public static async Task<ControlClient?> TryConnectAsync(TimeSpan timeout, CancellationToken ct = default)
    {
        var pipe = new NamedPipeClientStream(".", ControlPipe.Name, PipeDirection.InOut, ControlPipe.Options);
        try
        {
            await pipe.ConnectAsync(timeout, ct).ConfigureAwait(false);
            return new ControlClient(pipe);
        }
        catch (TimeoutException)
        {
            await pipe.DisposeAsync().ConfigureAwait(false);
            return null;
        }
        catch (IOException)
        {
            await pipe.DisposeAsync().ConfigureAwait(false);
            return null;
        }
    }

    /// <summary>Sends one request and returns its result. Throws ControlException on an error reply.</summary>
    public async Task<JsonNode?> CallAsync(string method, JsonObject? parameters = null, CancellationToken ct = default)
    {
        var id = Interlocked.Increment(ref _nextId);
        var request = new JsonObject { ["id"] = id, ["method"] = method, ["params"] = parameters ?? new JsonObject() };
        await _lines.WriteAsync(request, ct).ConfigureAwait(false);

        var reply = await _lines.ReadAsync(ct).ConfigureAwait(false)
            ?? throw new ControlException("The app closed the connection.");
        if (reply["error"] is JsonObject error)
            throw new ControlException(
                error["message"]?.GetValue<string>() ?? "Unknown error.",
                error["code"] is JsonValue code && code.TryGetValue<string>(out var c) ? c : null);
        return reply["result"]?.DeepClone();
    }

    public async ValueTask DisposeAsync()
    {
        _lines.Dispose();
        await _pipe.DisposeAsync().ConfigureAwait(false);
    }
}
