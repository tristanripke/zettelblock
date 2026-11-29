using System.Text.Json.Nodes;

namespace Zettelblock.Protocol;

/// <summary>
/// Agent permissions (ARCHITECTURE.md 8.2): one switch for each agent action. The user turns
/// them on and off in Settings, Agent permissions. The Shell checks them at the control
/// channel, so they cover zblock and the MCP server alike. All are on by default.
/// The Rust shell has the same table, so keep both in step.
/// </summary>
public static class AgentPermissions
{
    /// <summary>An agent action: the settings key, the zblock command, the group, and the label in Settings.</summary>
    public sealed record AgentAction(string Key, string Command, string Group, string Label);

    /// <summary>The error code of a call that a switch turns off (the error object of the reply has "code").</summary>
    public const string ErrorCode = "permissionDenied";

    /// <summary>The settings key. Only the Settings UI changes it, through the page-only call SetMethod.</summary>
    public const string SettingsKey = "agentPermissions";

    /// <summary>The shellCall method of the Settings page. It is not a control channel method.</summary>
    public const string SetMethod = "setAgentPermissions";

    /// <summary>The exit code of zblock for a call that a switch turns off.</summary>
    public const int ExitCode = 3;

    public static readonly IReadOnlyList<string> Groups = ["Read", "Edit", "Navigate", "Files", "App"];

    public static readonly IReadOnlyList<AgentAction> All =
    [
        new("tabs", "tabs", "Read", "List the open tabs"),
        new("read", "read", "Read", "Read the text of a tab"),
        new("outline", "outline", "Read", "Read the headings"),
        new("selection", "selection", "Read", "Read the selection"),
        new("settings", "settings", "Read", "Read the settings"),
        new("replace", "replace", "Edit", "Replace text"),
        new("insert", "insert", "Edit", "Insert text"),
        new("setText", "set-text", "Edit", "Replace the whole text"),
        new("open", "open", "Navigate", "Open files"),
        new("focus", "focus", "Navigate", "Show a tab"),
        new("scroll", "scroll", "Navigate", "Scroll"),
        new("select", "select", "Navigate", "Move the cursor or select"),
    new("arrange", "open --right", "Navigate", "Arrange panes"),
        new("save", "save", "Files", "Save a tab"),
        new("close", "close", "Files", "Close a tab"),
        new("rename", "rename", "Files", "Rename a file"),
        new("new", "new", "Files", "Make a new sheet"),
        new("set", "set", "App", "Change settings"),
        new("keymap", "set keymap", "App", "Change keyboard shortcuts"),
        new("theme", "theme", "App", "Change the theme"),
        new("width", "width", "App", "Change the text column width"),
        new("zoom", "zoom", "App", "Change the zoom"),
        new("mode", "mode", "App", "Change the view mode of a tab"),
        new("window", "window", "App", "Show, minimize, or maximize the window"),
    ];

    /// <summary>
    /// The switches that are off by default. A missing key in settings.json means the default.
    /// </summary>
    public static readonly IReadOnlySet<string> DefaultOff = new HashSet<string> { "keymap" };

    public static bool DefaultOn(string key) => !DefaultOff.Contains(key);

    private static readonly Dictionary<string, AgentAction> ByKey = All.ToDictionary(a => a.Key);

    public static bool IsKey(string key) => ByKey.ContainsKey(key);

    public static AgentAction Get(string key) => ByKey[key];

    /// <summary>
    /// The actions that a control channel call needs. Empty for calls without a switch (ping,
    /// the flush before a save, an unknown method: the method itself answers that).
    /// updateSettings needs one action for each kind of key: zoom, theme (mode, name),
    /// width (contentWidth), keymap (keyboard shortcuts), and set (all other keys).
    /// </summary>
    public static IReadOnlyList<string> ActionsFor(string method, JsonObject? p)
    {
        switch (method)
        {
            case Methods.ListTabs: return ["tabs"];
            case Methods.GetSettings: return ["settings"];
            case Methods.Open: return ["open"];
            case Methods.FocusTab: return ["focus"];
            case Methods.Save: return ["save"];
            case Methods.CloseTab: return ["close"];
            case Methods.Rename: return ["rename"];
            case Methods.New: return ["new"];
            case Methods.SetTheme: return ["theme"];
            case Methods.SetContentWidth: return ["width"];
            case Methods.SetViewMode: return ["mode"];
            case Methods.Window: return ["window"];
            case Methods.Editor:
                var op = p?["op"] is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;
                return op switch
                {
                    EditorOps.Read => ["read"],
                    EditorOps.Outline => ["outline"],
                    EditorOps.GetSelection => ["selection"],
                    EditorOps.Replace => ["replace"],
                    EditorOps.Insert => ["insert"],
                    EditorOps.SetText => ["setText"],
                    EditorOps.ScrollTo => ["scroll"],
                    EditorOps.SetSelection => ["select"],
                    _ => [],
                };
            case Methods.UpdateSettings:
                var actions = new List<string>();
                foreach (var key in p?.Select(kv => kv.Key) ?? [])
                {
                    var action = key switch
                    {
                        "zoom" => "zoom",
                        "mode" or "name" => "theme",
                        "contentWidth" => "width",
                        "keymap" => "keymap",
                        _ => "set",
                    };
                    if (!actions.Contains(action)) actions.Add(action);
                }
                return actions.Count == 0 ? ["set"] : actions;
            default:
                return [];
        }
    }

    /// <summary>The error text for a call that a switch turns off. zblock prints it after "zblock: ".</summary>
    public static string Message(string key) => key == "keymap"
        ? KeymapMessage
        : $"'{Get(key).Command}' is turned off in Zettelblock Settings, Agent permissions. Ask the user to turn it on.";

    /// <summary>The refusal for keyboard shortcuts while their switch is off (the default).</summary>
    public const string KeymapMessage =
        "Only the user can change keyboard shortcuts while the Agent permission for them is off. Ask the user to change them in Zettelblock Settings, Shortcuts, or to turn on the permission in Settings, Agent permissions.";

    /// <summary>
    /// The error text when an agent or the page tries to change the switches through updateSettings.
    /// The agent can pass it on to the user as it is.
    /// </summary>
    public const string OnlyInSettings =
        "Only the user can change what agents may do. Ask the user to open Zettelblock Settings, Agent permissions.";

    /// <summary>The refusal for updateMode from an agent (19.4, 18.8): only the user decides about network contact.</summary>
    public const string UpdateModeMessage =
        "Only the user can change how Zettelblock updates. Ask the user to open Zettelblock Settings, Updates.";

    /// <summary>
    /// The refusal for flashSeconds 0 from an agent (3.5). An agent can set 1 to 5 seconds, but not off. The highlight
    /// shows the user what an agent changed, so only the user turns it off.
    /// </summary>
    public const string FlashOffMessage =
        "Only the user can turn off the highlight of agent changes. Ask the user to open Zettelblock Settings, Appearance, Advanced.";

    /// <summary>The refusal for an agent call that touches what only the user changes, or null.</summary>
    public static string? AgentRefusal(string method, JsonObject? p)
    {
        if (method != Methods.UpdateSettings || p is null) return null;
        if (p.ContainsKey(SettingsKey)) return OnlyInSettings;
        if (p.ContainsKey("updateMode")) return UpdateModeMessage;
        if (p["flashSeconds"] is JsonValue flash && flash.TryGetValue<double>(out var seconds) && seconds == 0) return FlashOffMessage;
        return null;
    }

    /// <summary>The switches with all keys: a missing key has its default (on, except DefaultOff), and unknown keys go.</summary>
    public static Dictionary<string, bool> Normalize(IReadOnlyDictionary<string, bool>? stored) =>
        All.ToDictionary(a => a.Key, a => stored is not null && stored.TryGetValue(a.Key, out var on) ? on : DefaultOn(a.Key));

    public static JsonObject ToJson(IReadOnlyDictionary<string, bool> switches)
    {
        var o = new JsonObject();
        foreach (var a in All) o[a.Key] = switches.TryGetValue(a.Key, out var on) ? on : DefaultOn(a.Key);
        return o;
    }
}
