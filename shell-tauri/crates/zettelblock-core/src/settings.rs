//! settings.json (ARCHITECTURE.md sections 11 to 17 and 18.3.4).
//!
//! `systemTitleBar` and `updateMode` are in 19.4, and `showLogo` may be
//! missing (the system default, 18.3.8). Unknown keys stay in the file, so
//! an older and a newer version of the app never drop each other's keys.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::de::{self, Deserializer};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::keymap;
use crate::palette::Palette;
use crate::paths::path_key;
use crate::view_mode_store::ViewModeStore;

/// The theme names. "blatt" is the default (a theme name, not the product name).
pub const THEMES: [&str; 4] = ["blatt", "papier", "moos", "tinte"];
pub const DEFAULT_THEME: &str = "blatt";
/// The named colors that a user can give to an element.
pub const COLORS: [&str; 9] = ["violet", "blue", "teal", "green", "amber", "orange", "red", "pink", "gray"];
/// The elements that can have a named color, in the order of the settings menu.
/// "flash" is the highlight on outside and agent changes (3.5).
pub const COLOR_KEYS: [&str; 7] = ["links", "headings", "bold", "italic", "highlight", "code", "flash"];
/// The choices for the highlight on outside and agent changes, in seconds (3.5).
/// 0 is off. The default is 5 s.
pub const FLASH_SECONDS: [i64; 5] = [0, 1, 2, 3, 5];
pub const DEFAULT_FLASH_SECONDS: i64 = 5;

/// True for a whole number of seconds in FLASH_SECONDS.
pub fn is_flash_seconds(seconds: f64) -> bool {
    seconds.fract() == 0.0 && FLASH_SECONDS.iter().any(|&s| s as f64 == seconds)
}
pub const THEME_MODES: [&str; 3] = ["system", "light", "dark"];
pub const MIN_ZOOM: f64 = 0.5;
pub const MAX_ZOOM: f64 = 2.0;
pub const DEFAULT_ZOOM: f64 = 1.0;
pub const DEFAULT_CONTENT_WIDTH: f64 = 750.0;
pub const MIN_CONTENT_WIDTH: f64 = 400.0;
/// The update modes (18.8). None before the first-start answer.
pub const UPDATE_MODES: [&str; 3] = ["manual", "notify", "automatic"];

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WindowPlacement {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
    pub maximized: bool,
    /// Whether the window was dark at the last save. The window's colour at the next start uses it
    /// where the system tells its own mode only once a window exists. Not a setting.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dark: Option<bool>,
}

/// The named color of each element (11.3). None means "the theme decides".
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ColorChoices {
    pub links: Option<String>,
    pub headings: Option<String>,
    pub bold: Option<String>,
    pub italic: Option<String>,
    pub highlight: Option<String>,
    pub code: Option<String>,
    /// The highlight on outside and agent changes (3.5).
    pub flash: Option<String>,
}

impl ColorChoices {
    pub fn get(&self, key: &str) -> Result<Option<&str>, String> {
        Ok(match key {
            "links" => self.links.as_deref(),
            "headings" => self.headings.as_deref(),
            "bold" => self.bold.as_deref(),
            "italic" => self.italic.as_deref(),
            "highlight" => self.highlight.as_deref(),
            "code" => self.code.as_deref(),
            "flash" => self.flash.as_deref(),
            _ => return Err(format!("Unknown color element \"{key}\".")),
        })
    }

    pub fn set(&mut self, key: &str, color: Option<String>) -> Result<(), String> {
        let slot = match key {
            "links" => &mut self.links,
            "headings" => &mut self.headings,
            "bold" => &mut self.bold,
            "italic" => &mut self.italic,
            "highlight" => &mut self.highlight,
            "code" => &mut self.code,
            "flash" => &mut self.flash,
            _ => return Err(format!("Unknown color element \"{key}\".")),
        };
        *slot = color;
        Ok(())
    }

    /// Sets unknown color names to None.
    pub fn sanitize(&mut self) {
        for key in COLOR_KEYS {
            let bad = self.get(key).ok().flatten().is_some_and(|c| !COLORS.contains(&c));
            if bad {
                self.set(key, None).expect("a known key");
            }
        }
    }
}

/// The "spellcheck" settings (16.1). Old files have a plain true or false here.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpellcheckSettings {
    pub enabled: bool,
    /// BCP-47 tags. None means the default: the languages of the user.
    pub languages: Option<Vec<String>>,
    /// The personal word list ("Add to dictionary").
    pub words: Vec<String>,
}

impl Default for SpellcheckSettings {
    fn default() -> Self {
        Self { enabled: true, languages: None, words: Vec::new() }
    }
}

impl<'de> Deserialize<'de> for SpellcheckSettings {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(deserializer)?;
        let mut result = SpellcheckSettings::default();
        match value {
            Value::Bool(enabled) => result.enabled = enabled,
            Value::Null => {}
            Value::Object(map) => {
                for (name, v) in map {
                    match (name.to_lowercase().as_str(), v) {
                        ("enabled", Value::Bool(b)) => result.enabled = b,
                        ("languages", Value::Array(items)) => result.languages = Some(strings(&items)),
                        ("words", Value::Array(items)) => result.words = strings(&items),
                        _ => {}
                    }
                }
            }
            _ => return Err(de::Error::custom("spellcheck must be true, false, or an object")),
        }
        Ok(result)
    }
}

fn strings(items: &[Value]) -> Vec<String> {
    items.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect()
}

impl SpellcheckSettings {
    /// Removes empty and repeated entries.
    pub fn sanitize(&mut self) {
        if let Some(languages) = &mut self.languages {
            let mut out: Vec<String> = Vec::new();
            for l in languages.iter().map(|l| l.trim()).filter(|l| !l.is_empty()) {
                if !out.iter().any(|o| o.eq_ignore_ascii_case(l)) {
                    out.push(l.to_owned());
                }
            }
            *languages = out;
        }
        let mut words: Vec<String> = Vec::new();
        for w in self.words.iter().map(|w| w.trim()).filter(|w| !w.is_empty()) {
            if !words.iter().any(|o| o == w) {
                words.push(w.to_owned());
            }
        }
        self.words = words;
    }
}

pub const NEW_SHEET_CURRENT_FOLDER: &str = "currentFolder";
pub const NEW_SHEET_FIXED_FOLDER: &str = "fixedFolder";
pub const NEW_SHEET_ASK: &str = "ask";

/// Where a new sheet goes (14.1).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NewSheetSettings {
    pub location: String,
    /// The fixed folder (absolute). None means the default folder.
    pub folder: Option<String>,
}

impl Default for NewSheetSettings {
    fn default() -> Self {
        // Asking each time is the default for a new file (14.1).
        Self { location: NEW_SHEET_ASK.into(), folder: None }
    }
}

impl NewSheetSettings {
    pub fn sanitize(&mut self) {
        // Only a missing or unknown value means ask: a location that the user chose stays.
        if ![NEW_SHEET_CURRENT_FOLDER, NEW_SHEET_FIXED_FOLDER, NEW_SHEET_ASK].contains(&self.location.as_str()) {
            self.location = NEW_SHEET_ASK.into();
        }
        if self.folder.as_deref().is_some_and(|f| !is_fully_qualified(f)) {
            self.folder = None;
        }
    }

    /// The fixed folder in use: the setting, else `<Documents>/Zettelblock`.
    pub fn effective_folder(&self, documents: &Path) -> PathBuf {
        self.folder.as_ref().map_or_else(|| documents.join("Zettelblock"), PathBuf::from)
    }
}

/// An absolute path on this system: a drive or UNC path on Windows, a path
/// from "/" elsewhere.
pub fn is_fully_qualified(path: &str) -> bool {
    if cfg!(windows) {
        let p = path.replace('/', "\\");
        crate::guard::is_drive_path(&p) || (p.starts_with(r"\\") && p.len() > 2)
    } else {
        path.starts_with('/')
    }
}

fn default_content_width() -> Option<f64> {
    Some(DEFAULT_CONTENT_WIDTH)
}
fn default_theme_mode() -> String {
    "system".into()
}
fn default_theme_name() -> String {
    DEFAULT_THEME.into()
}
fn default_zoom() -> f64 {
    DEFAULT_ZOOM
}
fn default_flash_seconds() -> i64 {
    DEFAULT_FLASH_SECONDS
}

fn default_true() -> bool {
    true
}

/// Reads a switch that is on by default leniently: anything but false is on,
/// so a hand-edited file cannot stop the load.
fn lenient_on<'de, D: Deserializer<'de>>(deserializer: D) -> Result<bool, D::Error> {
    Ok(Value::deserialize(deserializer)? != Value::Bool(false))
}

/// Reads a switch that is off by default leniently: only true is on, so a
/// hand-edited file cannot stop the load.
fn lenient_off<'de, D: Deserializer<'de>>(deserializer: D) -> Result<bool, D::Error> {
    Ok(Value::deserialize(deserializer)? == Value::Bool(true))
}

fn default_language() -> String {
    crate::i18n::DEFAULT_LANGUAGE.to_owned()
}

/// Reads the UI language leniently: a value that is not one of the settings
/// gives "system", so a hand-edited file cannot stop the load.
fn lenient_language<'de, D: Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let value = Value::deserialize(deserializer)?;
    Ok(value.as_str().filter(|s| crate::i18n::LANGUAGE_SETTINGS.contains(s)).map_or_else(default_language, str::to_owned))
}

/// Reads flashSeconds leniently: a value that is not a whole number gives the
/// default, so a hand-edited file cannot stop the load. sanitize checks the choices.
fn lenient_flash_seconds<'de, D: Deserializer<'de>>(deserializer: D) -> Result<i64, D::Error> {
    let value = Value::deserialize(deserializer)?;
    Ok(value.as_f64().filter(|s| is_flash_seconds(*s)).map_or(DEFAULT_FLASH_SECONDS, |s| s as i64))
}

/// The contents of settings.json.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    /// "system", "light", or "dark".
    #[serde(default = "default_theme_mode")]
    pub theme: String,
    #[serde(default = "default_theme_name")]
    pub theme_name: String,
    #[serde(default)]
    pub colors: ColorChoices,
    #[serde(default = "default_zoom")]
    pub zoom: f64,
    #[serde(default)]
    pub spellcheck: SpellcheckSettings,
    /// The leaf in the title bar. None: the system default (18.3.8).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_logo: Option<bool>,
    /// The duration of the highlight on outside and agent changes, in seconds:
    /// 0 (off), 1, 2, 3, or 5 (3.5).
    #[serde(default = "default_flash_seconds", deserialize_with = "lenient_flash_seconds")]
    pub flash_seconds: i64,
    /// The format toolbar near a selection (5.2). On by default.
    #[serde(default = "default_true", deserialize_with = "lenient_on")]
    pub format_toolbar: bool,
    /// Line numbers in the editor (5). Off by default.
    #[serde(default, deserialize_with = "lenient_off")]
    pub line_numbers: bool,
    /// The word count bar at the bottom of a tab (5). Off by default.
    #[serde(default, deserialize_with = "lenient_off")]
    pub word_count: bool,
    /// HTML in markdown shows rendered. On by default. A tab can override it in its viewState.
    #[serde(default = "default_true", deserialize_with = "lenient_on")]
    pub render_html: bool,
    /// The What's new card after an update (19.5). On by default.
    #[serde(default = "default_true", deserialize_with = "lenient_on")]
    pub whats_new: bool,
    /// The UI language (20.2): "system" (the default), "en", or "de".
    #[serde(default = "default_language", deserialize_with = "lenient_language")]
    pub language: String,
    /// Use the title bar of the system (Linux, 18.3.8).
    #[serde(default)]
    pub system_title_bar: bool,
    /// "manual", "notify", "automatic", or None before the first-start answer (18.8).
    #[serde(default)]
    pub update_mode: Option<String>,
    #[serde(default)]
    pub palette: Option<Palette>,
    /// Every action with a chord or null, after sanitize.
    #[serde(default)]
    pub keymap: Option<Map<String, Value>>,
    #[serde(default)]
    pub new_sheet: NewSheetSettings,
    /// The text column width in px, or None for full width.
    #[serde(default = "default_content_width")]
    pub content_width: Option<f64>,
    #[serde(default)]
    pub window: Option<WindowPlacement>,
    #[serde(default)]
    pub tabs: Vec<String>,
    #[serde(default)]
    pub active_tab: Option<String>,
    /// The pane layout of each window, with paths (`panes::Layout::to_saved`).
    /// None while the one window has one pane.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub windows: Option<Vec<Value>>,
    /// The scroll position and selection of each open tab, by path, as opaque JSON (15).
    #[serde(default)]
    pub view_states: Option<Map<String, Value>>,
    /// The table sizes of recently closed files (closed_tables.rs, ARCHITECTURE.md 15).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closed_tables: Option<Map<String, Value>>,
    /// The picked view mode of a path, when it differs from the default (17.3).
    #[serde(default)]
    pub view_modes: Option<Map<String, Value>>,
    /// Agent permissions (8.2): every action with true or false, after sanitize.
    /// Only the Settings UI changes them (`setAgentPermissions`).
    #[serde(default)]
    pub agent_permissions: Option<Map<String, Value>>,
    /// Keys that this shell does not know. They stay in the file.
    #[serde(flatten)]
    pub other: Map<String, Value>,
}

impl Default for AppSettings {
    fn default() -> Self {
        serde_json::from_str("{}").expect("every field has a default")
    }
}

/// Clamps a zoom factor to 0.5 to 2.0 and rounds it to a 10 % step. A
/// value that is not finite gives 1.0.
pub fn clamp_zoom(zoom: f64) -> f64 {
    if zoom.is_finite() { (zoom.clamp(MIN_ZOOM, MAX_ZOOM) * 10.0).round() / 10.0 } else { DEFAULT_ZOOM }
}

/// At least 400 px, rounded (to even, as .NET Math.Round). None or NaN: full width.
pub fn clamp_content_width(width: Option<f64>) -> Option<f64> {
    width.filter(|w| !w.is_nan()).map(|w| w.max(MIN_CONTENT_WIDTH).round_ties_even())
}

impl AppSettings {
    /// Keeps the window's mode of this session beside its placement, when there is one.
    pub fn remember_window_mode(&mut self, dark: bool) {
        if let Some(window) = self.window.as_mut() {
            window.dark = Some(dark);
        }
    }

    /// Replaces missing and unknown values with the defaults.
    pub fn sanitize(&mut self) {
        self.content_width = clamp_content_width(self.content_width);
        if !THEME_MODES.contains(&self.theme.as_str()) {
            self.theme = "system".into();
        }
        if !THEMES.contains(&self.theme_name.as_str()) {
            self.theme_name = DEFAULT_THEME.into();
        }
        self.colors.sanitize();
        self.zoom = clamp_zoom(self.zoom);
        if !is_flash_seconds(self.flash_seconds as f64) {
            self.flash_seconds = DEFAULT_FLASH_SECONDS;
        }
        self.palette =self.palette.as_ref().and_then(Palette::sanitized);
        self.keymap = keymap::Keymap::new(self.keymap.as_ref()).to_json().as_object().cloned();
        if self.update_mode.as_deref().is_some_and(|m| !UPDATE_MODES.contains(&m)) {
            self.update_mode = None;
        }
        if let Some(states) = &self.view_states {
            let mut seen: Vec<String> = Vec::new();
            let mut out = Map::new();
            for (path, state) in states {
                let key = path_key(path);
                if state.is_object() && !seen.contains(&key) {
                    seen.push(key);
                    out.insert(path.clone(), state.clone());
                }
            }
            self.view_states = Some(out);
        }
        if let Some(store) = &self.closed_tables {
            let clean = crate::closed_tables::sanitize(store);
            self.closed_tables = (!clean.is_empty()).then_some(clean);
        }
        if self.view_modes.is_some() {
            self.view_modes = ViewModeStore::from_json(self.view_modes.as_ref()).snapshot().as_object().cloned();
        }
        self.new_sheet.sanitize();
        self.spellcheck.sanitize();
        // All 23 switches, a missing or bad one at its default (8.2).
        self.agent_permissions = Some(crate::permissions::normalize(self.agent_permissions.as_ref()));
    }
}

/// The instance name from ZETTELBLOCK_INSTANCE, or None for the normal
/// instance. Only letters, digits, '-', and '_' stay, at most 32.
pub fn instance() -> Option<String> {
    // A start through the desktop shell has no environment of its caller, so
    // it names the instance with an argument (package.rs).
    let arg = std::env::args().find_map(|a| a.strip_prefix(crate::package::INSTANCE_ARG).map(str::to_owned));
    // A test build can bake its instance in (tests/update_e2e.py): an installed test
    // copy starts without the caller's environment and must never use the real data.
    // Release builds do not set ZETTELBLOCK_BUILD_INSTANCE.
    let built = option_env!("ZETTELBLOCK_BUILD_INSTANCE").map(str::to_owned);
    clean_instance(&arg.or_else(|| std::env::var("ZETTELBLOCK_INSTANCE").ok()).or(built)?)
}

pub fn clean_instance(raw: &str) -> Option<String> {
    let clean: String = raw.trim().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(32).collect();
    (!clean.is_empty()).then_some(clean)
}

/// The folder name for settings and data: "Zettelblock" ("zettelblock" on
/// Linux), with "-<instance>" for a development instance.
pub fn data_folder_name(instance: Option<&str>) -> String {
    let base = if cfg!(any(windows, target_os = "macos")) { "Zettelblock" } else { "zettelblock" };
    match instance {
        Some(i) => format!("{base}-{i}"),
        None => base.to_owned(),
    }
}

/// Loads settings.json. A missing file gives the defaults. The result is sanitized.
///
/// A file that does not load as a whole is moved to
/// `settings.json.bad-<time>` first, so the next save cannot overwrite it. Then:
/// - A JSON object keeps every value that loads. Only a bad value takes its
///   default, so the agent switches that the user turned off stay off.
/// - Anything else gives the defaults with every agent switch off, because
///   nothing says which ones the user allowed. The user turns them on again in
///   Settings, Agent permissions.
pub fn load(file: &Path) -> AppSettings {
    let text = match fs::read_to_string(file) {
        Ok(text) => text,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return sanitized(AppSettings::default()),
        Err(e) => {
            log::warn!("Settings: cannot read {}: {e}", file.display());
            keep_bad_copy(file);
            return sanitized(no_agent_actions());
        }
    };
    if let Ok(settings) = serde_json::from_str::<AppSettings>(&text) {
        return sanitized(settings);
    }
    keep_bad_copy(file);
    let Ok(Value::Object(all)) = serde_json::from_str::<Value>(&text) else {
        log::warn!("Settings: {} is not JSON. The defaults load, with every agent action off.", file.display());
        return sanitized(no_agent_actions());
    };
    // Keep each value that loads on its own, and drop the ones that do not.
    let mut good = Map::new();
    for (key, value) in all {
        let one = Value::Object(Map::from_iter([(key.clone(), value.clone())]));
        if serde_json::from_value::<AppSettings>(one).is_ok() {
            good.insert(key, value);
        } else {
            log::warn!("Settings: {}: the value of {key} is not valid. It gets its default.", file.display());
        }
    }
    sanitized(serde_json::from_value(Value::Object(good)).unwrap_or_else(|_| no_agent_actions()))
}

fn sanitized(mut settings: AppSettings) -> AppSettings {
    settings.sanitize();
    settings
}

/// The defaults with every agent switch off: the state when the file says nothing that can be trusted.
fn no_agent_actions() -> AppSettings {
    let off: Map<String, Value> = crate::permissions::ALL.iter().map(|a| (a.key.to_owned(), Value::Bool(false))).collect();
    AppSettings { agent_permissions: Some(off), ..AppSettings::default() }
}

/// Moves a settings file that does not load aside, with a time in its name, so no copy is overwritten.
fn keep_bad_copy(file: &Path) {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let mut name = file.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".bad-{secs}"));
    let bad = file.with_file_name(name);
    match fs::rename(file, &bad) {
        Ok(()) => log::warn!("Settings: kept the settings that did not load as {}", bad.display()),
        Err(e) => log::warn!("Settings: cannot keep {} aside: {e}", file.display()),
    }
}

/// Saves settings.json atomically: a temporary file that reaches the disk (fsync),
/// then a rename over the old file.
pub fn save(file: &Path, settings: &AppSettings) -> io::Result<()> {
    if let Some(folder) = file.parent() {
        fs::create_dir_all(folder)?;
    }
    let temp = temp_path(file);
    {
        let mut out = fs::File::create(&temp)?;
        io::Write::write_all(&mut out, serde_json::to_string_pretty(settings).map_err(io::Error::other)?.as_bytes())?;
        out.sync_all()?;
    }
    fs::rename(&temp, file)?;
    #[cfg(unix)]
    if let Some(folder) = file.parent() {
        if let Ok(d) = fs::File::open(folder) {
            let _ = d.sync_all();
        }
    }
    Ok(())
}

fn temp_path(file: &Path) -> PathBuf {
    let mut name = file.file_name().unwrap_or_default().to_os_string();
    name.push(".tmp");
    file.with_file_name(name)
}

/// The file in the data folder that holds the version of the last run, for
/// host.updatedFrom (19.4). It is the Shell's own state, not a setting.
pub const LAST_VERSION_FILE: &str = "last-version.txt";

/// The version that ran before, when this run is the first one after a
/// version change, else None. A missing file means a new install (or a build
/// from before this file), and gives None too. The file then holds `current`.
/// A failed write is ignored: at worst the next start reports the same
/// version change again.
pub fn updated_from(file: &Path, current: &str) -> Option<String> {
    let before = fs::read_to_string(file).ok().map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    if before.as_deref() != Some(current) {
        if let Some(dir) = file.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let _ = fs::write(file, current);
    }
    before.filter(|v| v != current)
}

/// The file beside LAST_VERSION_FILE that holds the version of the last
/// privacy note the user acted on (host.privacyNoticeSeen, 19.4, 19.5).
pub const PRIVACY_NOTICE_FILE: &str = "privacy-notice-seen.txt";

/// A version as the release notes name it: three numbers, and an optional
/// pre-release or build part (1.0.0, 1.1.0-beta.2).
pub fn is_version(s: &str) -> bool {
    let (core, rest) = match s.find(['-', '+']) {
        Some(i) => (&s[..i], Some(&s[i + 1..])),
        None => (s, None),
    };
    let numbers: Vec<&str> = core.split('.').collect();
    s.len() <= 64
        && numbers.len() == 3
        && numbers.iter().all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        && rest.is_none_or(|r| !r.is_empty() && r.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-'))
}

/// The version of the last privacy note the user acted on. Without the file
/// it starts at the version that ran before (an update from a build without
/// this file), else at `current` (a new install): an install shows no older
/// note, and a note of this very update still shows.
pub fn privacy_notice_seen(file: &Path, updated_from: Option<&str>, current: &str) -> String {
    let stored = fs::read_to_string(file).ok().map(|s| s.trim().to_owned()).filter(|s| is_version(s));
    stored.unwrap_or_else(|| {
        let start = updated_from.filter(|v| is_version(v)).unwrap_or(current).to_owned();
        let _ = fs::write(file, &start);
        start
    })
}

/// Stores the version of the privacy note the user acted on (the page-only
/// call privacyNoticeSeen).
pub fn set_privacy_notice_seen(file: &Path, version: &str) -> io::Result<()> {
    if !is_version(version) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "Parameter version must be a version such as 1.0.0."));
    }
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    fs::write(file, version)
}

#[cfg(test)]
mod tests {
    //! The settings checks.
    use super::*;
    use serde_json::json;

    /// The window's mode goes beside its placement, never without one, and an older file without
    /// it loads with none.
    #[test]
    fn the_window_mode_is_kept_beside_the_placement() {
        let mut s = AppSettings::default();
        s.remember_window_mode(true);
        assert_eq!(s.window, None, "no placement, no mode");
        s.window = Some(WindowPlacement { width: 800.0, height: 600.0, ..WindowPlacement::default() });
        s.remember_window_mode(true);
        let saved = serde_json::to_value(&s).unwrap();
        assert_eq!(saved["window"]["dark"], json!(true));
        let back: AppSettings = serde_json::from_value(saved).unwrap();
        assert_eq!(back.window.and_then(|w| w.dark), Some(true));
        let old: WindowPlacement = serde_json::from_value(json!({ "left": 1.0, "top": 2.0, "width": 800.0, "height": 600.0, "maximized": false })).unwrap();
        assert_eq!(old.dark, None);
        assert!(serde_json::to_value(&old).unwrap().get("dark").is_none(), "no key while there is no mode");
    }

    #[test]
    fn updated_from_reports_the_version_before_once() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("Zettelblock").join(LAST_VERSION_FILE);
        assert_eq!(updated_from(&file, "1.0.0"), None, "a new install");
        assert_eq!(fs::read_to_string(&file).unwrap(), "1.0.0");
        assert_eq!(updated_from(&file, "1.0.0"), None, "a later start");
        assert_eq!(updated_from(&file, "1.1.0").as_deref(), Some("1.0.0"), "the first start after an update");
        assert_eq!(updated_from(&file, "1.1.0"), None, "only once");
        fs::write(&file, "1.1.0\r\n").unwrap();
        assert_eq!(updated_from(&file, "1.1.0"), None, "a line end counts as the same version");
    }

    #[test]
    fn privacy_notice_seen_starts_right_and_stores_valid_versions() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(PRIVACY_NOTICE_FILE);
        assert_eq!(privacy_notice_seen(&file, None, "1.0.0"), "1.0.0", "a new install shows no older note");
        assert_eq!(privacy_notice_seen(&file, Some("1.0.0"), "1.1.0"), "1.0.0", "the stored version stays over an update");
        set_privacy_notice_seen(&file, "1.1.0").unwrap();
        assert_eq!(privacy_notice_seen(&file, None, "1.1.0"), "1.1.0");
        let old = dir.path().join("old").join(PRIVACY_NOTICE_FILE);
        std::fs::create_dir_all(old.parent().unwrap()).unwrap();
        assert_eq!(privacy_notice_seen(&old, Some("0.9.0"), "1.0.0"), "0.9.0", "an update from a build without the file keeps the note of this update");
        assert!(set_privacy_notice_seen(&file, "../x").is_err() && set_privacy_notice_seen(&file, "1.0").is_err());
        fs::write(&file, "garbage").unwrap();
        assert_eq!(privacy_notice_seen(&file, None, "1.2.0"), "1.2.0", "a bad file counts as missing");
        for good in ["1.0.0", "10.20.30", "1.1.0-beta.2", "1.0.0+build.5"] {
            assert!(is_version(good), "{good}");
        }
        for bad in ["", "1.0", "1.0.0.0", "v1.0.0", "1.0.0-", "1.a.0", "1.0.0-be ta", "1.0.0\n"] {
            assert!(!is_version(bad), "{bad:?}");
        }
    }

    #[test]
    fn sanitize_theme_zoom_mode_colors() {
        let mut s: AppSettings = serde_json::from_value(json!({
            "themeName": "bogus", "zoom": 7, "theme": "purple", "colors": { "links": "blue", "bold": "neon" }
        }))
        .unwrap();
        s.sanitize();
        assert_eq!((s.theme_name.as_str(), s.zoom, s.theme.as_str()), ("blatt", 2.0, "system"));
        assert_eq!((s.colors.links.as_deref(), s.colors.bold.as_deref()), (Some("blue"), None));
        assert_eq!((clamp_zoom(1.25), clamp_zoom(0.1), clamp_zoom(f64::NAN)), (1.3, 0.5, 1.0));
        assert_eq!(clamp_content_width(Some(300.0)), Some(400.0));
        assert_eq!(clamp_content_width(Some(750.5)), Some(750.0), "rounds to even, as .NET does");
        assert_eq!(clamp_content_width(None), None);
    }

    #[test]
    fn spellcheck_old_and_new_forms() {
        let old: AppSettings = serde_json::from_value(json!({ "theme": "dark", "spellcheck": false, "zoom": 1.2 })).unwrap();
        assert!(!old.spellcheck.enabled && old.spellcheck.languages.is_none() && old.theme == "dark" && old.zoom == 1.2);
        let mut new: AppSettings = serde_json::from_value(json!({
            "spellcheck": { "enabled": true, "languages": ["de-DE", "en-US"], "words": ["Zettelblock", " ", "Zettelblock"] }
        }))
        .unwrap();
        new.sanitize();
        assert_eq!(new.spellcheck.languages.as_deref(), Some(&["de-DE".to_owned(), "en-US".to_owned()][..]));
        assert_eq!(new.spellcheck.words, ["Zettelblock"]);
        let written = serde_json::to_string(&new).unwrap();
        assert!(written.contains(r#""spellcheck":{"enabled":true,"languages":["de-DE","en-US"],"words":["Zettelblock"]}"#));
        assert!(serde_json::to_string(&AppSettings::default()).unwrap().contains(r#""languages":null"#));
    }

    #[test]
    fn defaults_and_new_keys() {
        let s = AppSettings::default();
        assert_eq!((s.theme.as_str(), s.theme_name.as_str(), s.zoom, s.content_width), ("system", "blatt", 1.0, Some(750.0)));
        assert!(s.spellcheck.enabled && s.show_logo.is_none() && !s.system_title_bar && s.update_mode.is_none());
        let full: AppSettings = serde_json::from_value(json!({ "contentWidth": null, "updateMode": "sometimes", "futureKey": [1, 2] })).unwrap();
        let mut full = full;
        full.sanitize();
        assert_eq!(full.content_width, None, "null is full width");
        assert_eq!(full.update_mode, None, "an unknown update mode means not answered");
        assert_eq!(serde_json::to_value(&full).unwrap()["futureKey"], json!([1, 2]), "unknown keys stay");
        let keymap = full.keymap.unwrap();
        // The default of the platform: ctrl+w, on macOS cmd+w.
        let close = if crate::keymap::MAC { "cmd+w" } else { "ctrl+w" };
        assert_eq!(keymap["closeTab"], close, "sanitize writes the full keymap");
    }

    #[test]
    fn view_modes_keep_only_valid_differences() {
        let p = |n: &str| if cfg!(windows) { format!(r"C:\d\{n}") } else { format!("/d/{n}") };
        let mut map = Map::new();
        for (name, mode) in [("a.md", "plain"), ("b.txt", "table"), ("c.json", "plain"), ("d.csv", "bogus"), ("e.csv", "markdown")] {
            map.insert(p(name), Value::String(mode.into()));
        }
        let mut s = AppSettings { view_modes: Some(map), ..AppSettings::default() };
        s.sanitize();
        let modes = s.view_modes.unwrap();
        assert_eq!(modes.len(), 2);
        assert_eq!(modes[&p("a.md")], "plain");
        assert_eq!(modes[&p("e.csv")], "markdown");
    }

    #[test]
    fn save_and_load_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("Zettelblock").join("settings.json");
        let mut s = AppSettings { theme_name: "moos".into(), tabs: vec!["/n/a.md".into()], ..AppSettings::default() };
        s.sanitize();
        save(&file, &s).unwrap();
        let back = load(&file);
        assert_eq!(back.theme_name, "moos");
        assert_eq!(back.tabs, ["/n/a.md"]);
        assert!(!temp_path(&file).exists());
        fs::write(&file, "{ not json").unwrap();
        assert_eq!(load(&file).theme_name, "blatt", "a broken file gives the defaults");
    }

    fn bad_copies(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).filter(|n| n.starts_with("settings.json.bad")).collect();
        v.sort();
        v
    }

    /// One bad value reset every setting, also the agent switches that the user turned off.
    #[test]
    fn one_bad_value_keeps_the_other_settings_and_the_agent_switches() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        fs::write(&file, r#"{ "theme": 123, "themeName": "moos", "agentPermissions": { "replace": false, "setText": false } }"#).unwrap();
        let s = load(&file);
        assert_eq!(s.theme_name, "moos", "the good value stays");
        assert_eq!(s.theme, "system", "only the bad value has its default");
        let p = s.agent_permissions.unwrap();
        assert_eq!((p["replace"].clone(), p["setText"].clone()), (Value::Bool(false), Value::Bool(false)), "a switch the user turned off stays off");
        assert_eq!(bad_copies(dir.path()).len(), 1, "the file as it was is kept");
    }

    #[test]
    fn a_file_that_is_not_json_is_kept_and_the_agent_switches_go_off() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        fs::write(&file, r#"{ "themeName": "moos", "agentPerm"#).unwrap();
        let s = load(&file);
        assert_eq!(s.theme_name, "blatt");
        let p = s.agent_permissions.unwrap();
        assert!(p.values().all(|v| *v == Value::Bool(false)), "nothing to read: no agent action until the user turns it on");
        let bad = bad_copies(dir.path());
        assert_eq!(bad.len(), 1);
        assert_eq!(fs::read_to_string(dir.path().join(&bad[0])).unwrap(), r#"{ "themeName": "moos", "agentPerm"#);
        assert!(!file.exists(), "the next save cannot overwrite the old file");
        // A second broken file keeps the first copy.
        fs::write(&file, "nope").unwrap();
        load(&file);
        assert_eq!(bad_copies(dir.path()).len(), 2);
    }

    #[test]
    fn a_good_file_makes_no_copy() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        save(&file, &AppSettings::default()).unwrap();
        load(&file);
        load(&dir.path().join("missing.json"));
        assert!(bad_copies(dir.path()).is_empty());
    }

    #[test]
    fn instance_names() {
        assert_eq!(clean_instance(" dev/../x "), Some("dev..x".replace('.', "")));
        assert_eq!(clean_instance("!!!"), None);
        assert_eq!(clean_instance(&"a".repeat(40)).unwrap().len(), 32);
    }

    #[test]
    fn flash_seconds_and_the_flash_color() {
        // A missing value is 5 s, an unknown or bad one goes back to 5 s, and a stored choice stays, 0 (off) and 2 too.
        let read = |json: &str| {
            let mut s: AppSettings = serde_json::from_str(json).unwrap();
            s.sanitize();
            s
        };
        assert_eq!(AppSettings::default().flash_seconds, 5, "a first start with no settings file");
        assert_eq!(read("{}").flash_seconds, 5);
        assert_eq!(read(r#"{"flashSeconds":0}"#).flash_seconds, 0);
        assert_eq!(read(r#"{"flashSeconds":2}"#).flash_seconds, 2, "a settings file that holds 2 keeps it");
        // The file always holds the value, also at the default, so a later default never changes a saved choice.
        assert_eq!(serde_json::to_value(AppSettings::default()).unwrap()["flashSeconds"].as_i64(), Some(DEFAULT_FLASH_SECONDS));
        assert_eq!(read(r#"{"flashSeconds":5}"#).flash_seconds, 5);
        assert_eq!(read(r#"{"flashSeconds":4}"#).flash_seconds, DEFAULT_FLASH_SECONDS);
        assert_eq!(read(r#"{"flashSeconds":1.5}"#).flash_seconds, DEFAULT_FLASH_SECONDS);
        assert_eq!(read(r#"{"flashSeconds":"3"}"#).flash_seconds, DEFAULT_FLASH_SECONDS);
        assert!(is_flash_seconds(3.0) && !is_flash_seconds(3.5) && !is_flash_seconds(-1.0));
        // The seventh color: a named color stays, an unknown one goes back to the theme.
        assert_eq!(COLOR_KEYS.len(), 7);
        assert_eq!(read(r#"{"colors":{"flash":"teal"}}"#).colors.flash.as_deref(), Some("teal"));
        assert_eq!(read(r#"{"colors":{"flash":"plaid"}}"#).colors.flash, None);
        let json = serde_json::to_value(read(r#"{"flashSeconds":3,"colors":{"flash":"amber"}}"#)).unwrap();
        assert_eq!((json["flashSeconds"].as_i64(), json["colors"]["flash"].as_str()), (Some(3), Some("amber")));
        // The format toolbar: on by default, false turns it off, a bad value is on.
        assert!(read("{}").format_toolbar && !read(r#"{"formatToolbar":false}"#).format_toolbar && read(r#"{"formatToolbar":"no"}"#).format_toolbar);
        // Line numbers and the word count: off by default, true turns them on, a bad value is off.
        assert!(!read("{}").line_numbers && read(r#"{"lineNumbers":true}"#).line_numbers && !read(r#"{"lineNumbers":"yes"}"#).line_numbers);
        assert!(!read("{}").word_count && read(r#"{"wordCount":true}"#).word_count && !read(r#"{"wordCount":1}"#).word_count);
        let json = serde_json::to_value(read(r#"{"lineNumbers":true}"#)).unwrap();
        assert_eq!((&json["lineNumbers"], &json["wordCount"]), (&Value::Bool(true), &Value::Bool(false)));
        // What's new: on by default, false turns it off, a bad value is on.
        assert!(read("{}").whats_new && !read(r#"{"whatsNew":false}"#).whats_new && read(r#"{"whatsNew":"no"}"#).whats_new);
        assert_eq!(json["whatsNew"], Value::Bool(true));
        // Render HTML: on by default, false turns it off, a bad value is on.
        assert!(read("{}").render_html && !read(r#"{"renderHtml":false}"#).render_html && read(r#"{"renderHtml":"no"}"#).render_html);
        assert_eq!(json["renderHtml"], Value::Bool(true));
        // New sheets (14.1): ask by default and for an unknown value, and a stored choice stays.
        assert_eq!(read("{}").new_sheet.location, NEW_SHEET_ASK);
        assert_eq!(read(r#"{"newSheet":{"location":"somewhere"}}"#).new_sheet.location, NEW_SHEET_ASK);
        assert_eq!(read(r#"{"newSheet":{"folder":null}}"#).new_sheet.location, NEW_SHEET_ASK);
        assert_eq!(read(r#"{"newSheet":{"location":"currentFolder"}}"#).new_sheet.location, NEW_SHEET_CURRENT_FOLDER);
        // The UI language: system by default, en and de stay, and anything else is system.
        assert_eq!((read("{}").language.as_str(), read(r#"{"language":"de"}"#).language.as_str()), ("system", "de"));
        assert_eq!((read(r#"{"language":"fr"}"#).language.as_str(), read(r#"{"language":3}"#).language.as_str()), ("system", "system"));
        assert_eq!(serde_json::to_value(read(r#"{"formatToolbar":false}"#)).unwrap()["formatToolbar"], Value::Bool(false));
    }
}
