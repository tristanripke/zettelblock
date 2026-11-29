//! A settings change (`updateSettings`, ARCHITECTURE.md 18.3.4), checked
//! before anything applies.
//!
//! `SETTINGS` describes each setting that a change may name: its key, the
//! kind of its value, the agent action whose switch guards it, the refusal
//! that only the user may lift, and the text that agents see.
//! `SettingsPatch::parse` checks a change against it. It checks every field
//! first, so a bad field changes nothing. The patch holds the values as
//! checked. The caller applies them, with the rounding and the cleaning that
//! each setting needs.
//!
//! The agent switches (`agentPermissions`) are not in the table: only the
//! Settings page changes them, through its own call, so a change that names
//! them is refused first.

use serde_json::{Map, Value};

use crate::i18n::LANGUAGE_SETTINGS;
use crate::keymap::Keymap;
use crate::permissions;
use crate::settings::{self, COLORS, COLOR_KEYS, THEME_MODES, THEMES, UPDATE_MODES};

/// The kind of value that a setting takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SettingKind {
    /// true or false.
    Bool,
    /// One string of a fixed list.
    Choice(&'static [&'static str]),
    /// A number from `settings::MIN_ZOOM` to `settings::MAX_ZOOM`.
    Zoom,
    /// A width in pixels (`settings::MIN_CONTENT_WIDTH` or more), or null for full width.
    ContentWidth,
    /// One of `settings::FLASH_SECONDS`.
    FlashSeconds,
    /// An object of `COLOR_KEYS`, each with a name of `COLORS` or null.
    Colors,
    /// true, false, or an object with enabled, languages, and words.
    Spellcheck,
    /// An object of keymap actions, each with a chord, "default", or null.
    Keymap,
    /// An object with location and folder.
    NewSheet,
}

/// What only the user may change, in Settings. The control channel refuses
/// it for an agent before the call runs (`permissions::agent_refusal`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UserOnly {
    /// An agent may set every valid value while the switch of its action is on.
    No,
    /// Only the page may set it. `SettingsPatch::parse` refuses it a second
    /// time for a change that does not come from the page.
    Always(&'static str),
    /// An agent may set every valid value except 0, which turns the feature off.
    Zero(&'static str),
}

/// A field of an object setting, with the text that agents see.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FieldSpec {
    pub key: &'static str,
    pub text: &'static str,
}

/// The description of one setting.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SettingSpec {
    pub key: &'static str,
    pub kind: SettingKind,
    /// The agent action (`permissions::ALL`) whose switch guards a change of this setting.
    pub action: &'static str,
    pub user_only: UserOnly,
    /// The description in the MCP schema. None for a setting that the schema does not offer.
    pub text: Option<&'static str>,
    /// The fields of an object setting that have their own text.
    pub fields: &'static [FieldSpec],
}

const fn spec(key: &'static str, kind: SettingKind, action: &'static str, text: Option<&'static str>) -> SettingSpec {
    SettingSpec { key, kind, action, user_only: UserOnly::No, text, fields: &[] }
}

/// Every setting that a change may name, in the order of the "Unknown setting" error.
pub const SETTINGS: [SettingSpec; 18] = [
    spec("mode", SettingKind::Choice(&THEME_MODES), "theme", Some("system follows the system.")),
    spec("name", SettingKind::Choice(&THEMES), "theme", Some("The theme. The default is blatt.")),
    spec(
        "colors",
        SettingKind::Colors,
        "set",
        Some("A color for some elements. Each value is a color name, or null to use the theme color. Elements that you do not give keep their color."),
    ),
    spec(
        "zoom",
        SettingKind::Zoom,
        "zoom",
        Some("Zoom of the document content (the text, tables, and images), 0.5 to 2.0 (50 % to 200 %). The tabs, menus, and Settings keep their size. Zettelblock rounds it to a 10 % step."),
    ),
    SettingSpec {
        fields: &[
            FieldSpec { key: "enabled", text: "Spell check is on." },
            FieldSpec {
                key: "languages",
                text: "The languages to check, as BCP-47 tags such as \"en-US\" or \"de-DE\". Use any number. Each language must be installed in the system. An unknown tag is an error that lists the installed ones. This list replaces the old list.",
            },
            FieldSpec { key: "words", text: "The personal word list. These words are never marked. This list replaces the old list." },
        ],
        ..spec(
            "spellcheck",
            SettingKind::Spellcheck,
            "set",
            Some("Spell check with the spell checker of the system. Give only the fields to change. A word is marked only when no chosen language knows it."),
        )
    },
    spec("contentWidth", SettingKind::ContentWidth, "width", Some("Width of the text column in pixels (400 or more), or null for full width.")),
    spec(
        "keymap",
        SettingKind::Keymap,
        "keymap",
        Some("New key chords for some actions. A chord is lowercase: modifiers in the order ctrl, cmd (macOS), alt, shift, then the key, joined with +. Examples: \"ctrl+w\", \"ctrl+shift+t\", \"ctrl+alt+minus\", \"f5\". A chord needs ctrl or alt (or cmd on macOS), except f1 to f12. Use null to remove the key of an action, or \"default\" to restore its default key. Two actions cannot share a chord. ctrl+1 to ctrl+9 (cmd+1 to cmd+9 on macOS) are fixed."),
    ),
    SettingSpec {
        fields: &[
            FieldSpec {
                key: "location",
                text: "currentFolder: the folder of the current tab. fixedFolder: the folder in folder. ask: the user picks a file.",
            },
            FieldSpec { key: "folder", text: "The fixed folder. A relative path starts at the working folder of this server." },
        ],
        ..spec("newSheet", SettingKind::NewSheet, "set", Some("Where a new sheet goes."))
    },
    spec("showLogo", SettingKind::Bool, "set", Some("Show the Zettelblock leaf at the left of the title bar.")),
    SettingSpec {
        user_only: UserOnly::Zero(permissions::FLASH_OFF_MESSAGE),
        ..spec(
            "flashSeconds",
            SettingKind::FlashSeconds,
            "set",
            Some("How long changed text stays highlighted after an agent or another program writes it, in seconds. 0 turns the highlight off. The default is 2."),
        )
    },
    spec("formatToolbar", SettingKind::Bool, "set", Some("Show the format toolbar near a text selection in markdown views. The default is true.")),
    spec("lineNumbers", SettingKind::Bool, "set", Some("Show line numbers at the left of the text. The default is false.")),
    spec("wordCount", SettingKind::Bool, "set", Some("Show the word count bar at the bottom of each tab. The default is false.")),
    spec(
        "renderHtml",
        SettingKind::Bool,
        "set",
        Some("Show HTML in markdown files rendered (true) or as source text (false). The user can change it for one tab. The default is true."),
    ),
    spec(
        "whatsNew",
        SettingKind::Bool,
        "set",
        Some("Show a small card with the highlights of a new version once after an update. A change to the privacy notice also shows when this is false. The default is true."),
    ),
    spec("language", SettingKind::Choice(&LANGUAGE_SETTINGS), "set", None),
    spec("systemTitleBar", SettingKind::Bool, "set", None),
    SettingSpec { user_only: UserOnly::Always(permissions::UPDATE_MODE_MESSAGE), ..spec("updateMode", SettingKind::Choice(&UPDATE_MODES), "set", None) },
];

/// The description of a setting, or None for a key that is not a setting.
pub fn setting(key: &str) -> Option<&'static SettingSpec> {
    SETTINGS.iter().find(|s| s.key == key)
}

/// The error for a key that is not a setting.
pub fn unknown_setting_message(key: &str) -> String {
    let known: Vec<&str> = SETTINGS.iter().map(|s| s.key).collect();
    format!("Unknown setting \"{key}\". Known settings: {}.", known.join(", "))
}

/// The error for spell check languages that the system cannot check. Windows has its own text.
pub fn unsupported_message(unsupported: &[&String], supported: &[String]) -> String {
    let list: Vec<&str> = unsupported.iter().map(|s| s.as_str()).collect();
    if cfg!(windows) {
        format!(
            "Windows has no spell checker for {}. Supported here: {}. Add languages in the Windows settings (Time and language, Language and region).",
            list.join(", "),
            supported.join(", ")
        )
    } else {
        format!("This system has no spell checker for {}. Supported here: {}.", list.join(", "), supported.join(", "))
    }
}

/// The state that two checks need. `parse` asks for each only when the change names it.
pub trait PatchContext {
    /// The tags of every language that the system can check. Asked only for `spellcheck.languages`.
    fn supported_languages(&self) -> Vec<String>;
    /// The keymap in use, for a dry run of a keymap change. Asked only for `keymap`.
    fn keymap(&self) -> Keymap;
}

/// The spellcheck fields of a change. None leaves a field as it is.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SpellcheckPatch {
    pub enabled: Option<bool>,
    /// The installed spelling of each tag, in the order given. Repeats stay.
    pub languages: Option<Vec<String>>,
    /// Trimmed and not empty. Repeats stay.
    pub words: Option<Vec<String>>,
}

/// The newSheet fields of a change. None leaves a field as it is.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NewSheetPatch {
    pub location: Option<String>,
    /// An absolute folder path, as given.
    pub folder: Option<String>,
}

/// A checked settings change. None leaves a setting as it is.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SettingsPatch {
    pub mode: Option<String>,
    pub name: Option<String>,
    /// Each color element, in the order given, with a color name or None for the theme color.
    pub colors: Option<Vec<(String, Option<String>)>>,
    /// In range, not rounded yet.
    pub zoom: Option<f64>,
    pub spellcheck: SpellcheckPatch,
    /// Some(None) is full width.
    pub content_width: Option<Option<f64>>,
    /// The chords as given. A dry run on the keymap in use accepted them.
    pub keymap: Option<Map<String, Value>>,
    pub new_sheet: NewSheetPatch,
    pub show_logo: Option<bool>,
    pub flash_seconds: Option<i64>,
    pub format_toolbar: Option<bool>,
    pub line_numbers: Option<bool>,
    pub word_count: Option<bool>,
    pub render_html: Option<bool>,
    pub whats_new: Option<bool>,
    pub language: Option<String>,
    pub system_title_bar: Option<bool>,
    pub update_mode: Option<String>,
}

impl SettingsPatch {
    /// Checks a change. `from_page` is true for the Settings page: only the
    /// page may name a setting with `UserOnly::Always`. The first bad field
    /// gives the error, in a fixed order of the checks.
    pub fn parse(p: &Map<String, Value>, from_page: bool, ctx: &impl PatchContext) -> Result<Self, String> {
        if p.contains_key(permissions::SETTINGS_KEY) {
            return Err(permissions::ONLY_IN_SETTINGS.into());
        }
        if let Some(unknown) = p.keys().find(|k| setting(k).is_none()) {
            return Err(unknown_setting_message(unknown));
        }
        if !from_page {
            let page_only = SETTINGS.iter().filter(|s| p.contains_key(s.key)).find_map(|s| match s.user_only {
                UserOnly::Always(refusal) => Some(refusal),
                _ => None,
            });
            if let Some(refusal) = page_only {
                return Err(refusal.into());
            }
        }
        let update_mode = choice(p, "updateMode", &UPDATE_MODES, || "Parameter updateMode must be manual, notify, or automatic.".into())?;
        let system_title_bar = switch(p, "systemTitleBar")?;
        let mode = choice(p, "mode", &THEME_MODES, || "Parameter mode must be system, light, or dark.".into())?;
        let name = choice(p, "name", &THEMES, || format!("Parameter name must be one of {}.", THEMES.join(", ")))?;
        let colors = p.get("colors").map(parse_colors).transpose()?;
        let zoom = p.get("zoom").map(parse_zoom).transpose()?;
        let spellcheck = p.get("spellcheck").map(|v| parse_spellcheck(v, ctx)).transpose()?.unwrap_or_default();
        let show_logo = switch(p, "showLogo")?;
        let language = choice(p, "language", &LANGUAGE_SETTINGS, || "Parameter language must be system, en, or de.".into())?;
        let format_toolbar = switch(p, "formatToolbar")?;
        let line_numbers = switch(p, "lineNumbers")?;
        let word_count = switch(p, "wordCount")?;
        let render_html = switch(p, "renderHtml")?;
        let whats_new = switch(p, "whatsNew")?;
        let flash_seconds = p.get("flashSeconds").map(parse_flash_seconds).transpose()?;
        let content_width = p.get("contentWidth").map(parse_content_width).transpose()?;
        let keymap = p.get("keymap").map(|v| parse_keymap(v, ctx)).transpose()?;
        let new_sheet = p.get("newSheet").map(parse_new_sheet).transpose()?.unwrap_or_default();
        Ok(Self {
            mode,
            name,
            colors,
            zoom,
            spellcheck,
            content_width,
            keymap,
            new_sheet,
            show_logo,
            flash_seconds,
            format_toolbar,
            line_numbers,
            word_count,
            render_html,
            whats_new,
            language,
            system_title_bar,
            update_mode,
        })
    }
}

/// A string of `allowed`, or the error of `message` for any other value.
fn choice(p: &Map<String, Value>, key: &str, allowed: &[&str], message: impl FnOnce() -> String) -> Result<Option<String>, String> {
    match p.get(key) {
        None => Ok(None),
        Some(Value::String(s)) if allowed.contains(&s.as_str()) => Ok(Some(s.clone())),
        Some(_) => Err(message()),
    }
}

fn switch(p: &Map<String, Value>, key: &str) -> Result<Option<bool>, String> {
    match p.get(key) {
        None => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(_) => Err(format!("Parameter {key} must be true or false.")),
    }
}

fn parse_colors(v: &Value) -> Result<Vec<(String, Option<String>)>, String> {
    let colors = v.as_object().ok_or("Parameter colors must be an object, for example {\"links\":\"blue\"}.")?;
    let mut list = Vec::new();
    for (key, value) in colors {
        if !COLOR_KEYS.contains(&key.as_str()) {
            return Err(format!("Unknown color element \"{key}\". Use {}.", COLOR_KEYS.join(", ")));
        }
        let color = match value {
            Value::Null => None,
            Value::String(s) if COLORS.contains(&s.as_str()) => Some(s.clone()),
            _ => return Err(format!("Color of {key} must be one of {}, or null for the theme color.", COLORS.join(", "))),
        };
        list.push((key.clone(), color));
    }
    Ok(list)
}

fn parse_zoom(v: &Value) -> Result<f64, String> {
    let zoom = v.as_f64().filter(|z| z.is_finite()).ok_or("Parameter zoom must be a number from 0.5 to 2.0.")?;
    // A small slack, so a value such as 2.0000000001 from a float sum still passes.
    if !(settings::MIN_ZOOM - 1e-9..=settings::MAX_ZOOM + 1e-9).contains(&zoom) {
        return Err("Parameter zoom must be from 0.5 to 2.0 (50 % to 200 %).".into());
    }
    Ok(zoom)
}

fn parse_spellcheck(v: &Value, ctx: &impl PatchContext) -> Result<SpellcheckPatch, String> {
    let mut patch = SpellcheckPatch::default();
    match v {
        Value::Bool(b) => patch.enabled = Some(*b),
        Value::Object(o) => {
            if let Some(bad) = o.keys().find(|k| !matches!(k.as_str(), "enabled" | "languages" | "words")) {
                return Err(format!("Unknown spellcheck field \"{bad}\". Use enabled, languages, and words."));
            }
            if let Some(e) = o.get("enabled") {
                patch.enabled = Some(e.as_bool().ok_or("spellcheck.enabled must be true or false.")?);
            }
            if let Some(l) = o.get("languages") {
                let list = string_array(l, "spellcheck.languages")?;
                let supported = ctx.supported_languages();
                let unsupported: Vec<&String> = list.iter().filter(|l| !supported.iter().any(|s| s.eq_ignore_ascii_case(l))).collect();
                if !unsupported.is_empty() {
                    return Err(unsupported_message(&unsupported, &supported));
                }
                // The installed spelling of the tag, such as de-DE for DE-de.
                patch.languages = Some(list.iter().map(|l| supported.iter().find(|s| s.eq_ignore_ascii_case(l)).cloned().unwrap_or_else(|| l.clone())).collect());
            }
            if let Some(w) = o.get("words") {
                patch.words = Some(string_array(w, "spellcheck.words")?);
            }
        }
        _ => return Err("Parameter spellcheck must be an object with enabled, languages, and words, or true or false.".into()),
    }
    Ok(patch)
}

/// An array of strings, each trimmed and not empty.
fn string_array(v: &Value, name: &str) -> Result<Vec<String>, String> {
    let array = v.as_array().ok_or_else(|| format!("{name} must be an array of strings."))?;
    array
        .iter()
        .map(|item| item.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned).ok_or_else(|| format!("{name} must hold non-empty strings.")))
        .collect()
}

fn parse_flash_seconds(v: &Value) -> Result<i64, String> {
    match v.as_f64() {
        Some(s) if settings::is_flash_seconds(s) => Ok(s as i64),
        _ => {
            let choices: Vec<String> = settings::FLASH_SECONDS.iter().map(i64::to_string).collect();
            Err(format!("Parameter flashSeconds must be one of {} (seconds of the highlight on agent changes, and 0 is off).", choices.join(", ")))
        }
    }
}

fn parse_content_width(v: &Value) -> Result<Option<f64>, String> {
    match v {
        Value::Null => Ok(None),
        _ => match v.as_f64() {
            Some(d) if d.is_finite() && d >= settings::MIN_CONTENT_WIDTH => Ok(Some(d)),
            _ => Err("Parameter contentWidth must be a number of pixels (400 or more), or null for full width.".into()),
        },
    }
}

fn parse_keymap(v: &Value, ctx: &impl PatchContext) -> Result<Map<String, Value>, String> {
    let chords = v.as_object().ok_or("Parameter keymap must be an object, for example {\"closeTab\":\"ctrl+alt+w\"}.")?;
    for (action, value) in chords {
        if !(value.is_null() || value.is_string()) {
            return Err(format!("The chord of {action} must be a string such as \"ctrl+w\", \"default\", or null."));
        }
    }
    // A dry run on a copy, so a bad chord changes no other setting.
    ctx.keymap().update(chords)?;
    Ok(chords.clone())
}

fn parse_new_sheet(v: &Value) -> Result<NewSheetPatch, String> {
    let sheet = v.as_object().ok_or("Parameter newSheet must be an object with location and folder.")?;
    let mut patch = NewSheetPatch::default();
    if sheet.contains_key("location") {
        let allowed = [settings::NEW_SHEET_CURRENT_FOLDER, settings::NEW_SHEET_FIXED_FOLDER, settings::NEW_SHEET_ASK];
        let location = sheet.get("location").and_then(Value::as_str).filter(|l| allowed.contains(l));
        patch.location = Some(location.ok_or("newSheet.location must be one of currentFolder, fixedFolder, ask.")?.to_owned());
    }
    if sheet.contains_key("folder") {
        let folder = sheet.get("folder").and_then(Value::as_str).filter(|f| settings::is_fully_qualified(f));
        patch.folder = Some(folder.ok_or("newSheet.folder must be an absolute folder path.")?.to_owned());
    }
    Ok(patch)
}

#[cfg(test)]
mod tests {
    //! These checks pin the results and the error texts of updateSettings as
    //! the control channel and the Settings page see them.
    use super::*;
    use crate::protocol::{Call, Method};

    const UPDATE: Call = Call::of(Method::UpdateSettings);
    use serde_json::json;
    use std::cell::Cell;
    use std::path::Path;

    /// A context with two installed languages and the default keymap of
    /// Windows and Linux. It counts how often parse asks for each.
    struct Ctx {
        languages: Vec<String>,
        language_asks: Cell<u32>,
        keymap_asks: Cell<u32>,
    }

    impl Ctx {
        fn new() -> Self {
            Self { languages: vec!["de-DE".into(), "en-US".into()], language_asks: Cell::new(0), keymap_asks: Cell::new(0) }
        }
    }

    impl PatchContext for Ctx {
        fn supported_languages(&self) -> Vec<String> {
            self.language_asks.set(self.language_asks.get() + 1);
            self.languages.clone()
        }
        fn keymap(&self) -> Keymap {
            self.keymap_asks.set(self.keymap_asks.get() + 1);
            Keymap::defaults_for(false)
        }
    }

    fn obj(v: Value) -> Map<String, Value> {
        v.as_object().cloned().expect("an object")
    }

    fn page(v: Value) -> Result<SettingsPatch, String> {
        SettingsPatch::parse(&obj(v), true, &Ctx::new())
    }

    fn agent(v: Value) -> Result<SettingsPatch, String> {
        SettingsPatch::parse(&obj(v), false, &Ctx::new())
    }

    fn error(v: Value) -> String {
        page(v).expect_err("a refused change")
    }

    fn golden(relative: &str) -> Value {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(relative);
        let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
        serde_json::from_str(&text).expect("a golden file is JSON")
    }

    /// The error message of a case of the control channel's golden replies.
    fn golden_error(label: &str) -> String {
        let cases = golden("../../tests/golden/control_replies.json");
        let case = cases.as_array().unwrap().iter().find(|c| c["label"] == label).unwrap_or_else(|| panic!("no golden case {label}"));
        case["reply"]["error"]["message"].as_str().expect("an error reply").to_owned()
    }

    /// A valid value of each setting, for the checks of the table.
    fn sample(key: &str) -> Value {
        match setting(key).expect("a setting").kind {
            SettingKind::Bool => json!(true),
            SettingKind::Choice(list) => json!(list[1]),
            SettingKind::Zoom => json!(1.5),
            SettingKind::ContentWidth => json!(700),
            SettingKind::FlashSeconds => json!(3),
            SettingKind::Colors => json!({ "links": "blue" }),
            SettingKind::Spellcheck => json!({ "enabled": false }),
            SettingKind::Keymap => json!({ "closeTab": "ctrl+alt+w" }),
            SettingKind::NewSheet => json!({ "location": "ask" }),
        }
    }

    /// The settings that a patch changes, by key.
    fn changed(p: &SettingsPatch) -> Vec<&'static str> {
        let all = [
            ("mode", p.mode.is_some()),
            ("name", p.name.is_some()),
            ("colors", p.colors.is_some()),
            ("zoom", p.zoom.is_some()),
            ("spellcheck", p.spellcheck != SpellcheckPatch::default()),
            ("contentWidth", p.content_width.is_some()),
            ("keymap", p.keymap.is_some()),
            ("newSheet", p.new_sheet != NewSheetPatch::default()),
            ("showLogo", p.show_logo.is_some()),
            ("flashSeconds", p.flash_seconds.is_some()),
            ("formatToolbar", p.format_toolbar.is_some()),
            ("lineNumbers", p.line_numbers.is_some()),
            ("wordCount", p.word_count.is_some()),
            ("renderHtml", p.render_html.is_some()),
            ("whatsNew", p.whats_new.is_some()),
            ("language", p.language.is_some()),
            ("systemTitleBar", p.system_title_bar.is_some()),
            ("updateMode", p.update_mode.is_some()),
        ];
        all.iter().filter(|(_, set)| *set).map(|(k, _)| *k).collect()
    }

    #[test]
    fn the_table_names_each_setting_once_and_parse_reads_each() {
        let mut keys: Vec<&str> = SETTINGS.iter().map(|s| s.key).collect();
        keys.sort_unstable();
        keys.dedup();
        assert_eq!(keys.len(), SETTINGS.len(), "the keys are unique");
        assert!(setting(permissions::SETTINGS_KEY).is_none(), "the agent switches are not a setting of the table");
        for s in &SETTINGS {
            let patch = page(json!({ s.key: sample(s.key) })).unwrap_or_else(|e| panic!("{}: {e}", s.key));
            assert_eq!(changed(&patch), [s.key], "parse reads {} into its own field", s.key);
        }
    }

    #[test]
    fn the_unknown_setting_error_lists_the_table() {
        let text = error(json!({ "noSuchKey": 1 }));
        assert_eq!(text, golden_error("an unknown setting"));
        assert_eq!(
            text,
            "Unknown setting \"noSuchKey\". Known settings: mode, name, colors, zoom, spellcheck, contentWidth, keymap, newSheet, showLogo, flashSeconds, formatToolbar, lineNumbers, wordCount, renderHtml, whatsNew, language, systemTitleBar, updateMode."
        );
        let listed: Vec<&str> = text.split("Known settings: ").nth(1).unwrap().trim_end_matches('.').split(", ").collect();
        let table: Vec<&str> = SETTINGS.iter().map(|s| s.key).collect();
        assert_eq!(listed, table, "every key of the table, and nothing else");
        // The first unknown key in the order of the change.
        assert!(error(json!({ "zoom": 1.0, "b": 1, "a": 1 })).starts_with("Unknown setting \"b\"."));
    }

    #[test]
    fn the_action_of_each_setting_is_the_switch_that_the_control_channel_checks() {
        for s in &SETTINGS {
            assert!(permissions::is_key(s.action), "{}: {} is an agent action", s.key, s.action);
            assert_eq!(permissions::actions_for(UPDATE, &obj(json!({ s.key: sample(s.key) }))), [s.action], "{}", s.key);
        }
        assert!(permissions::DEFAULT_OFF.contains(&setting("keymap").unwrap().action), "keyboard shortcuts are off for agents by default");
    }

    #[test]
    fn what_only_the_user_changes_agrees_with_the_control_channel() {
        for s in &SETTINGS {
            let one = obj(json!({ s.key: sample(s.key) }));
            let zero = obj(json!({ s.key: 0 }));
            match s.user_only {
                UserOnly::No => assert_eq!(permissions::agent_refusal(UPDATE, &one), None, "{}", s.key),
                UserOnly::Always(refusal) => assert_eq!(permissions::agent_refusal(UPDATE, &one), Some(refusal), "{}", s.key),
                UserOnly::Zero(refusal) => {
                    assert_eq!(permissions::agent_refusal(UPDATE, &zero), Some(refusal), "{}", s.key);
                    assert_eq!(permissions::agent_refusal(UPDATE, &one), None, "{}: other values pass", s.key);
                }
            }
        }
        assert_eq!(setting("updateMode").unwrap().user_only, UserOnly::Always(permissions::UPDATE_MODE_MESSAGE));
        assert_eq!(setting("flashSeconds").unwrap().user_only, UserOnly::Zero(permissions::FLASH_OFF_MESSAGE));
    }

    #[test]
    fn the_texts_are_the_ones_that_agents_see() {
        let replies = golden("../zblock/tests/golden/mcp.json");
        let tools = replies["replies"].as_array().unwrap().iter().find_map(|r| r["result"]["tools"].as_array()).expect("the tool list");
        let tool = tools.iter().find(|t| t["name"] == "update_settings").expect("update_settings");
        let props = tool["inputSchema"]["properties"].as_object().unwrap();
        for s in &SETTINGS {
            let schema = props.get(s.key);
            assert_eq!(schema.map(|p| p["description"].as_str().unwrap()), s.text, "{}", s.key);
            for field in s.fields {
                assert_eq!(schema.unwrap()["properties"][field.key]["description"], field.text, "{}.{}", s.key, field.key);
            }
            let schema_fields = schema.and_then(|p| p["properties"].as_object()).map_or(0, |f| f.values().filter(|v| v.get("description").is_some()).count());
            assert_eq!(schema_fields, s.fields.len(), "{}: every field with a text", s.key);
        }
        assert!(props.keys().all(|k| setting(k).is_some()), "the schema offers no key outside the table");
    }

    #[test]
    fn the_refusals_come_first() {
        assert_eq!(error(json!({ "agentPermissions": { "read": false } })), golden_error("the agent switches"));
        assert_eq!(error(json!({ "noSuchKey": 1, "agentPermissions": {} })), permissions::ONLY_IN_SETTINGS, "from the page too, and before an unknown key");
        assert_eq!(agent(json!({ "updateMode": "off" })).unwrap_err(), golden_error("the update mode"));
        assert_eq!(agent(json!({ "updateMode": "notify" })).unwrap_err(), permissions::UPDATE_MODE_MESSAGE);
        assert_eq!(agent(json!({ "updateMode": "notify", "noSuchKey": 1 })).unwrap_err(), unknown_setting_message("noSuchKey"), "an unknown key comes before");
        assert_eq!(agent(json!({ "zoom": "x", "updateMode": "notify" })).unwrap_err(), permissions::UPDATE_MODE_MESSAGE, "before the check of a value");
        assert_eq!(page(json!({ "updateMode": "notify" })).unwrap().update_mode.as_deref(), Some("notify"));
        // The control channel refuses flashSeconds 0 for an agent. parse itself takes it, as the Settings page needs.
        assert_eq!(agent(json!({ "flashSeconds": 0 })).unwrap().flash_seconds, Some(0));
    }

    #[test]
    fn choices() {
        assert_eq!(error(json!({ "updateMode": "off" })), "Parameter updateMode must be manual, notify, or automatic.");
        assert_eq!(error(json!({ "updateMode": null })), "Parameter updateMode must be manual, notify, or automatic.");
        assert_eq!(error(json!({ "mode": "dim" })), "Parameter mode must be system, light, or dark.");
        assert_eq!(error(json!({ "mode": null })), "Parameter mode must be system, light, or dark.");
        assert_eq!(error(json!({ "name": "Moos" })), "Parameter name must be one of blatt, papier, moos, tinte.");
        assert_eq!(error(json!({ "language": "fr" })), "Parameter language must be system, en, or de.");
        let p = page(json!({ "mode": "dark", "name": "tinte", "language": "de", "updateMode": "automatic" })).unwrap();
        assert_eq!((p.mode.as_deref(), p.name.as_deref(), p.language.as_deref(), p.update_mode.as_deref()), (Some("dark"), Some("tinte"), Some("de"), Some("automatic")));
    }

    #[test]
    fn switches() {
        for key in ["systemTitleBar", "showLogo", "formatToolbar", "lineNumbers", "wordCount", "renderHtml", "whatsNew"] {
            for bad in [json!("true"), json!(1), json!(null)] {
                assert_eq!(error(json!({ key: bad })), format!("Parameter {key} must be true or false."));
            }
        }
        let p = page(json!({ "showLogo": false, "formatToolbar": false, "lineNumbers": true, "wordCount": true, "renderHtml": false, "whatsNew": false, "systemTitleBar": true })).unwrap();
        assert_eq!(
            (p.show_logo, p.format_toolbar, p.line_numbers, p.word_count, p.render_html, p.whats_new, p.system_title_bar),
            (Some(false), Some(false), Some(true), Some(true), Some(false), Some(false), Some(true))
        );
    }

    #[test]
    fn colors() {
        let p = page(json!({ "colors": { "flash": "teal", "links": null, "bold": "gray" } })).unwrap();
        assert_eq!(p.colors.unwrap(), [("flash".into(), Some("teal".into())), ("links".into(), None), ("bold".into(), Some("gray".into()))]);
        assert_eq!(page(json!({ "colors": {} })).unwrap().colors, Some(vec![]));
        assert_eq!(error(json!({ "colors": "blue" })), "Parameter colors must be an object, for example {\"links\":\"blue\"}.");
        assert_eq!(error(json!({ "colors": { "fill": "red" } })), "Unknown color element \"fill\". Use links, headings, bold, italic, highlight, code, flash.");
        assert_eq!(
            error(json!({ "colors": { "links": "neon" } })),
            "Color of links must be one of violet, blue, teal, green, amber, orange, red, pink, gray, or null for the theme color."
        );
        assert_eq!(error(json!({ "colors": { "links": "blue", "fill": 1, "code": "neon" } })), "Unknown color element \"fill\". Use links, headings, bold, italic, highlight, code, flash.", "in the order of the change");
    }

    #[test]
    fn zoom() {
        for (value, kept) in [(json!(0.5), 0.5), (json!(2), 2.0), (json!(1.25), 1.25), (json!(2.0000000005), 2.0000000005), (json!(0.4999999995), 0.4999999995)] {
            assert_eq!(page(json!({ "zoom": value })).unwrap().zoom, Some(kept), "{value}: in range, not rounded yet");
        }
        for out in [json!(2.01), json!(0.49), json!(0), json!(-1)] {
            assert_eq!(error(json!({ "zoom": out })), "Parameter zoom must be from 0.5 to 2.0 (50 % to 200 %).", "{out}");
        }
        for bad in [json!("1"), json!(null), json!(true), json!([1])] {
            assert_eq!(error(json!({ "zoom": bad })), "Parameter zoom must be a number from 0.5 to 2.0.", "{bad}");
        }
    }

    #[test]
    fn spellcheck() {
        assert_eq!(page(json!({ "spellcheck": false })).unwrap().spellcheck, SpellcheckPatch { enabled: Some(false), ..Default::default() });
        assert_eq!(page(json!({ "spellcheck": {} })).unwrap().spellcheck, SpellcheckPatch::default());
        let p = page(json!({ "spellcheck": { "enabled": true, "languages": ["EN-us", " de-DE ", "en-US"], "words": [" Zettel ", "Zettel"] } })).unwrap();
        assert_eq!(
            p.spellcheck,
            SpellcheckPatch {
                enabled: Some(true),
                languages: Some(vec!["en-US".into(), "de-DE".into(), "en-US".into()]),
                words: Some(vec!["Zettel".into(), "Zettel".into()]),
            },
            "the installed spelling, trimmed, and repeats stay for the caller"
        );
        assert_eq!(error(json!({ "spellcheck": "on" })), "Parameter spellcheck must be an object with enabled, languages, and words, or true or false.");
        assert_eq!(error(json!({ "spellcheck": null })), "Parameter spellcheck must be an object with enabled, languages, and words, or true or false.");
        assert_eq!(error(json!({ "spellcheck": { "enabled": true, "lang": [] } })), "Unknown spellcheck field \"lang\". Use enabled, languages, and words.");
        assert_eq!(error(json!({ "spellcheck": { "words": 5, "enabled": "yes" } })), "spellcheck.enabled must be true or false.", "enabled is checked first");
        assert_eq!(error(json!({ "spellcheck": { "languages": "de-DE" } })), "spellcheck.languages must be an array of strings.");
        assert_eq!(error(json!({ "spellcheck": { "languages": ["de-DE", " "] } })), "spellcheck.languages must hold non-empty strings.");
        assert_eq!(error(json!({ "spellcheck": { "words": ["a", 1] } })), "spellcheck.words must hold non-empty strings.");
        assert_eq!(error(json!({ "spellcheck": { "words": "a" } })), "spellcheck.words must be an array of strings.");
        let (fr, xx) = ("fr-FR".to_owned(), "xx".to_owned());
        let supported = ["de-DE".to_owned(), "en-US".to_owned()];
        assert_eq!(error(json!({ "spellcheck": { "languages": ["fr-FR", "de-de", "xx"] } })), unsupported_message(&[&fr, &xx], &supported));
        assert_eq!(error(json!({ "spellcheck": { "languages": ["xx"], "words": 5 } })), unsupported_message(&[&xx], &supported), "languages before words");
    }

    #[test]
    fn the_unsupported_language_text() {
        let (fr, xx) = ("fr-FR".to_owned(), "xx".to_owned());
        let text = unsupported_message(&[&fr, &xx], &["de-DE".to_owned(), "en-US".to_owned()]);
        if cfg!(windows) {
            assert_eq!(text, "Windows has no spell checker for fr-FR, xx. Supported here: de-DE, en-US. Add languages in the Windows settings (Time and language, Language and region).");
        } else {
            assert_eq!(text, "This system has no spell checker for fr-FR, xx. Supported here: de-DE, en-US.");
        }
    }

    #[test]
    fn flash_seconds() {
        for (value, kept) in [(json!(0), 0), (json!(1), 1), (json!(3.0), 3), (json!(5), 5)] {
            assert_eq!(page(json!({ "flashSeconds": value })).unwrap().flash_seconds, Some(kept));
        }
        for bad in [json!(4), json!(1.5), json!(-1), json!("3"), json!(null), json!(10)] {
            assert_eq!(
                error(json!({ "flashSeconds": bad })),
                "Parameter flashSeconds must be one of 0, 1, 2, 3, 5 (seconds of the highlight on agent changes, and 0 is off).",
                "{bad}"
            );
        }
    }

    #[test]
    fn content_width() {
        assert_eq!(page(json!({ "contentWidth": null })).unwrap().content_width, Some(None), "null is full width");
        assert_eq!(page(json!({ "contentWidth": 400 })).unwrap().content_width, Some(Some(400.0)));
        assert_eq!(page(json!({ "contentWidth": 750.5 })).unwrap().content_width, Some(Some(750.5)), "not rounded yet");
        assert_eq!(page(json!({ "contentWidth": 100000 })).unwrap().content_width, Some(Some(100000.0)), "no upper limit");
        for bad in [json!(399.9), json!(0), json!("700"), json!(false)] {
            assert_eq!(error(json!({ "contentWidth": bad })), "Parameter contentWidth must be a number of pixels (400 or more), or null for full width.", "{bad}");
        }
    }

    #[test]
    fn keymap() {
        let chords = json!({ "closeTab": "ctrl+alt+w", "save": null, "find": "default" });
        assert_eq!(page(json!({ "keymap": chords.clone() })).unwrap().keymap, Some(obj(chords)), "the chords as given");
        assert_eq!(error(json!({ "keymap": "ctrl+w" })), "Parameter keymap must be an object, for example {\"closeTab\":\"ctrl+alt+w\"}.");
        assert_eq!(error(json!({ "keymap": { "closeTab": 5 } })), "The chord of closeTab must be a string such as \"ctrl+w\", \"default\", or null.");
        assert_eq!(
            error(json!({ "keymap": { "noAction": "ctrl+q", "closeTab": true } })),
            "The chord of closeTab must be a string such as \"ctrl+w\", \"default\", or null.",
            "the type of every chord comes before the dry run"
        );
        // The dry run gives the keymap's own errors, unchanged.
        for changes in [json!({ "noAction": "ctrl+q" }), json!({ "closeTab": "ctrl+s" }), json!({ "closeTab": "w" })] {
            let expected = Keymap::defaults_for(false).update(&obj(changes.clone())).unwrap_err();
            assert_eq!(error(json!({ "keymap": changes })), expected);
        }
        assert!(error(json!({ "keymap": { "noAction": "ctrl+q" } })).starts_with("Unknown action \"noAction\". Known actions: newTab, openFiles, save,"));
        assert!(error(json!({ "keymap": { "closeTab": "ctrl+s" } })).starts_with("Chord \"ctrl+s\" is in use by "));
    }

    #[test]
    fn new_sheet() {
        let folder = if cfg!(windows) { r"C:\Notes" } else { "/notes" };
        let p = page(json!({ "newSheet": { "location": "fixedFolder", "folder": folder } })).unwrap();
        assert_eq!(p.new_sheet, NewSheetPatch { location: Some("fixedFolder".into()), folder: Some(folder.into()) });
        assert_eq!(page(json!({ "newSheet": { "other": 1 } })).unwrap().new_sheet, NewSheetPatch::default(), "other fields are ignored");
        assert_eq!(error(json!({ "newSheet": "ask" })), "Parameter newSheet must be an object with location and folder.");
        for bad in [json!("desk"), json!(null), json!(1)] {
            assert_eq!(error(json!({ "newSheet": { "location": bad } })), "newSheet.location must be one of currentFolder, fixedFolder, ask.");
        }
        for bad in [json!("notes/sub"), json!(null), json!("")] {
            assert_eq!(error(json!({ "newSheet": { "folder": bad } })), "newSheet.folder must be an absolute folder path.");
        }
        assert_eq!(error(json!({ "newSheet": { "folder": "x", "location": "desk" } })), "newSheet.location must be one of currentFolder, fixedFolder, ask.", "location first");
    }

    /// With two bad fields, the first check in this order gives the error:
    /// updateMode, systemTitleBar, mode, name, colors, zoom, spellcheck,
    /// showLogo, language, formatToolbar, lineNumbers, wordCount, renderHtml,
    /// whatsNew, flashSeconds, contentWidth, keymap, newSheet.
    #[test]
    fn the_order_of_the_checks() {
        let order = [
            ("updateMode", json!(1)),
            ("systemTitleBar", json!(1)),
            ("mode", json!(1)),
            ("name", json!(1)),
            ("colors", json!(1)),
            ("zoom", json!("x")),
            ("spellcheck", json!(1)),
            ("showLogo", json!(1)),
            ("language", json!(1)),
            ("formatToolbar", json!(1)),
            ("lineNumbers", json!(1)),
            ("wordCount", json!(1)),
            ("renderHtml", json!(1)),
            ("whatsNew", json!(1)),
            ("flashSeconds", json!(9)),
            ("contentWidth", json!(1)),
            ("keymap", json!(1)),
            ("newSheet", json!(1)),
        ];
        assert_eq!(order.len(), SETTINGS.len());
        for (i, (first, first_bad)) in order.iter().enumerate() {
            let alone = error(json!({ *first: first_bad.clone() }));
            for (later, later_bad) in &order[i + 1..] {
                // The later field comes first in the change, so the order of the change does not decide.
                let mut both = Map::new();
                both.insert((*later).to_owned(), later_bad.clone());
                both.insert((*first).to_owned(), first_bad.clone());
                assert_eq!(SettingsPatch::parse(&both, true, &Ctx::new()).unwrap_err(), alone, "{first} before {later}");
            }
        }
    }

    #[test]
    fn the_context_is_asked_only_when_needed() {
        let ctx = Ctx::new();
        SettingsPatch::parse(&obj(json!({ "zoom": 1.0, "spellcheck": { "enabled": true, "words": [] } })), true, &ctx).unwrap();
        assert_eq!((ctx.language_asks.get(), ctx.keymap_asks.get()), (0, 0));
        SettingsPatch::parse(&obj(json!({ "spellcheck": { "languages": ["de-DE"] }, "keymap": {} })), true, &ctx).unwrap();
        assert_eq!((ctx.language_asks.get(), ctx.keymap_asks.get()), (1, 1));
    }

    #[test]
    fn an_empty_change_changes_nothing() {
        assert_eq!(page(json!({})).unwrap(), SettingsPatch::default());
        assert_eq!(agent(json!({})).unwrap(), SettingsPatch::default());
    }
}
