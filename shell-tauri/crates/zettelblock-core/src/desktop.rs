//! The title bar settings of the Linux desktop (18.3.8): pure
//! parsers for the values that the app reads from the XDG Desktop Portal,
//! GSettings or GTK, and KDE `kwinrc`. The app module `desktop` does the
//! reading, and this module only turns the raw values into `windowState` fields.

/// The controls of the own title bar: the side, the buttons in order, the style.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ButtonLayout {
    pub side: &'static str,
    pub buttons: Vec<&'static str>,
}

impl Default for ButtonLayout {
    /// Ubuntu and most desktops: minimize, maximize, close on the right.
    fn default() -> Self {
        ButtonLayout { side: "right", buttons: vec!["minimize", "maximize", "close"] }
    }
}

/// The control style from `XDG_CURRENT_DESKTOP` (a list split by ':', for
/// example "ubuntu:GNOME"): GNOME and Ubuntu give Yaru, KDE gives Breeze, all
/// others give the neutral style.
pub fn style_for(current_desktop: Option<&str>) -> &'static str {
    let names: Vec<String> = current_desktop.unwrap_or("").split(':').map(|s| s.trim().to_ascii_lowercase()).collect();
    if names.iter().any(|n| n == "kde") {
        "breeze"
    } else if names.iter().any(|n| n == "gnome" || n == "ubuntu" || n == "unity") {
        "yaru"
    } else {
        "neutral"
    }
}

/// True for a KDE desktop (`XDG_CURRENT_DESKTOP`).
pub fn is_kde(current_desktop: Option<&str>) -> bool {
    style_for(current_desktop) == "breeze"
}

/// Puts one side of the layout together. The contract has one side, so the
/// side with the close button wins (else the side with buttons, else the
/// right). Buttons of the other side follow at the outer end.
fn pick(left: Vec<&'static str>, right: Vec<&'static str>) -> ButtonLayout {
    let close_left = left.contains(&"close");
    let close_right = right.contains(&"close");
    let use_left = close_left || (!close_right && !left.is_empty() && right.is_empty());
    let (side, mut main, other) = if use_left { ("left", left, right) } else { ("right", right, left) };
    for b in other {
        if !main.contains(&b) {
            if side == "left" {
                main.insert(0, b);
            } else {
                main.push(b);
            }
        }
    }
    ButtonLayout { side, buttons: main }
}

fn gnome_button(name: &str) -> Option<&'static str> {
    match name.trim() {
        "minimize" => Some("minimize"),
        "maximize" => Some("maximize"),
        "close" => Some("close"),
        _ => None,
    }
}

/// GNOME `button-layout` and GTK `gtk-decoration-layout`, for example
/// "appmenu:minimize,maximize,close" or "close,minimize,maximize:". Names
/// other than minimize, maximize, and close (appmenu, icon, menu, spacer)
/// are skipped. Returns None for a value with no ':'.
pub fn parse_gnome_layout(value: &str) -> Option<ButtonLayout> {
    let (left, right) = value.trim().trim_matches('\'').split_once(':')?;
    let side = |s: &str| -> Vec<&'static str> {
        let mut out = Vec::new();
        for b in s.split(',').filter_map(gnome_button) {
            if !out.contains(&b) {
                out.push(b);
            }
        }
        out
    };
    Some(pick(side(left), side(right)))
}

/// KDE `ButtonsOnLeft` and `ButtonsOnRight` (one letter for each button:
/// I minimize, A maximize, X close, M menu, S all desktops, H help, F keep
/// above, B keep below, L shade, N application menu, _ spacer). A missing key
/// takes the KDE default ("MS" on the left, "HIAX" on the right).
pub fn parse_kde_layout(on_left: Option<&str>, on_right: Option<&str>) -> ButtonLayout {
    let side = |s: &str| -> Vec<&'static str> {
        let mut out = Vec::new();
        for b in s.chars().filter_map(|c| match c {
            'I' => Some("minimize"),
            'A' => Some("maximize"),
            'X' => Some("close"),
            _ => None,
        }) {
            if !out.contains(&b) {
                out.push(b);
            }
        }
        out
    };
    pick(side(on_left.unwrap_or("MS")), side(on_right.unwrap_or("HIAX")))
}

/// GNOME `action-double-click-titlebar` and GTK `gtk-titlebar-double-click`
/// to the `doubleClick` value: maximize, minimize, menu, or none.
pub fn gnome_double_click(value: &str) -> &'static str {
    match value.trim().trim_matches('\'') {
        "toggle-maximize" | "toggle-maximize-horizontally" | "toggle-maximize-vertically" => "maximize",
        "minimize" => "minimize",
        "menu" => "menu",
        "none" | "lower" | "toggle-shade" => "none",
        _ => "maximize",
    }
}

/// KDE `TitlebarDoubleClickCommand` (group `[Windows]` of `kwinrc`). The
/// default (no key) is Maximize.
pub fn kde_double_click(value: Option<&str>) -> &'static str {
    match value.map(str::trim) {
        None | Some("") => "maximize",
        Some(v) if v.starts_with("Maximize") => "maximize",
        Some("Minimize") => "minimize",
        Some("Operations menu" | "Window Operations Menu") => "menu",
        Some(_) => "none",
    }
}

/// The portal `accent-color` (three numbers from 0 to 1) as "#rrggbb".
/// Values outside 0 to 1 mean "no accent color" (the portal convention).
pub fn accent_hex(rgb: (f64, f64, f64)) -> Option<String> {
    let (r, g, b) = rgb;
    let ok = |v: f64| v.is_finite() && (0.0..=1.0).contains(&v);
    if !(ok(r) && ok(g) && ok(b)) {
        return None;
    }
    let byte = |v: f64| (v * 255.0).round() as u8;
    Some(format!("#{:02x}{:02x}{:02x}", byte(r), byte(g), byte(b)))
}

/// The MIME types of 18.6: the Linux packages and the AppImage menu entry.
pub const MIME_TYPES: [&str; 12] = [
    "text/markdown",
    "text/x-markdown",
    "text/plain",
    "text/x-log",
    "application/json",
    "application/yaml",
    "application/x-yaml",
    "application/toml",
    "application/xml",
    "text/xml",
    "text/csv",
    "text/tab-separated-values",
];

/// The name of the menu entry and the icon of the AppImage (the app identifier).
pub const DESKTOP_ID: &str = "app.zettelblock";

/// Every menu entry that Zettelblock writes holds this key, so it removes only its own.
pub const DESKTOP_MARKER: &str = "X-Zettelblock-AppImage=true";

/// One argument of `Exec` in a .desktop file: quoted, with `"`, `` ` ``,
/// `$`, and `\` escaped (Desktop Entry Specification, "The Exec key").
pub fn exec_quote(path: &str) -> String {
    let mut out = String::from("\"");
    for c in path.chars() {
        if matches!(c, '"' | '`' | '$' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    out
}

/// The .desktop file of "Add to the applications menu" for an AppImage at `exec`.
pub fn desktop_entry(exec: &str) -> String {
    format!(
        "[Desktop Entry]\nType=Application\nName=Zettelblock\nComment=Markdown editor with live preview\nExec={} %F\nIcon={DESKTOP_ID}\nTerminal=false\nCategories=Office;TextEditor;Utility;\nMimeType={};\nStartupWMClass=zettelblock\n{DESKTOP_MARKER}\n",
        exec_quote(exec),
        MIME_TYPES.join(";")
    )
}

/// The AppImage path in the `Exec` line of an entry, or None.
pub fn desktop_entry_exec(text: &str) -> Option<String> {
    let line = text.lines().find_map(|l| l.strip_prefix("Exec="))?;
    let quoted = line.strip_suffix(" %F").unwrap_or(line).strip_prefix('"')?.strip_suffix('"')?;
    let mut out = String::new();
    let mut escaped = false;
    for c in quoted.chars() {
        if escaped || c != '\\' {
            out.push(c);
            escaped = false;
        } else {
            escaped = true;
        }
    }
    Some(out)
}

/// One value of an INI file like `kwinrc`: the key in `[group]`. Later
/// lines win, and `key[$e]` style suffixes count as the key.
pub fn ini_value(text: &str, group: &str, key: &str) -> Option<String> {
    let mut in_group = false;
    let mut found = None;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            in_group = line == format!("[{group}]");
            continue;
        }
        if !in_group || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            let k = k.trim();
            let k = k.split_once('[').map_or(k, |(base, _)| base);
            if k == key {
                found = Some(v.trim().to_owned());
            }
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn styles() {
        assert_eq!(style_for(Some("ubuntu:GNOME")), "yaru");
        assert_eq!(style_for(Some("GNOME")), "yaru");
        assert_eq!(style_for(Some("KDE")), "breeze");
        assert_eq!(style_for(Some("XFCE")), "neutral");
        assert_eq!(style_for(None), "neutral");
        assert!(is_kde(Some("KDE")) && !is_kde(Some("GNOME")));
    }

    #[test]
    fn gnome_layouts() {
        let l = parse_gnome_layout("appmenu:minimize,maximize,close").unwrap();
        assert_eq!((l.side, l.buttons), ("right", vec!["minimize", "maximize", "close"]));
        let l = parse_gnome_layout("close,minimize,maximize:").unwrap();
        assert_eq!((l.side, l.buttons), ("left", vec!["close", "minimize", "maximize"]));
        // The Fedora and GNOME default: only close.
        let l = parse_gnome_layout("appmenu:close").unwrap();
        assert_eq!((l.side, l.buttons), ("right", vec!["close"]));
        // No buttons at all.
        let l = parse_gnome_layout(":").unwrap();
        assert_eq!((l.side, l.buttons), ("right", Vec::<&str>::new()));
        // Split over two sides: close decides, the rest goes to the outer end.
        let l = parse_gnome_layout("minimize:close").unwrap();
        assert_eq!((l.side, l.buttons), ("right", vec!["close", "minimize"]));
        assert_eq!(parse_gnome_layout("'icon:minimize,close'").unwrap().buttons, vec!["minimize", "close"]);
        assert!(parse_gnome_layout("close").is_none());
    }

    #[test]
    fn kde_layouts() {
        let l = parse_kde_layout(None, None);
        assert_eq!((l.side, l.buttons), ("right", vec!["minimize", "maximize", "close"]));
        let l = parse_kde_layout(Some("XIA"), Some("M"));
        assert_eq!((l.side, l.buttons), ("left", vec!["close", "minimize", "maximize"]));
    }

    #[test]
    fn double_clicks() {
        assert_eq!(gnome_double_click("toggle-maximize"), "maximize");
        assert_eq!(gnome_double_click("'minimize'"), "minimize");
        assert_eq!(gnome_double_click("menu"), "menu");
        assert_eq!(gnome_double_click("lower"), "none");
        assert_eq!(kde_double_click(None), "maximize");
        assert_eq!(kde_double_click(Some("Maximize (vertical only)")), "maximize");
        assert_eq!(kde_double_click(Some("Minimize")), "minimize");
        assert_eq!(kde_double_click(Some("Shade")), "none");
    }

    #[test]
    fn accents() {
        assert_eq!(accent_hex((0.913, 0.329, 0.125)).as_deref(), Some("#e95420"));
        assert_eq!(accent_hex((-1.0, -1.0, -1.0)), None);
        assert_eq!(accent_hex((2.0, 0.0, 0.0)), None);
    }

    #[test]
    fn appimage_entry() {
        let path = "/home/a b/Apps/Zettel$block.AppImage";
        let text = desktop_entry(path);
        assert!(text.starts_with("[Desktop Entry]\n"));
        assert!(text.contains("Exec=\"/home/a b/Apps/Zettel\\$block.AppImage\" %F\n"));
        assert!(text.contains("MimeType=text/markdown;text/x-markdown;"));
        assert!(text.contains("Icon=app.zettelblock\n") && text.contains(DESKTOP_MARKER));
        assert_eq!(desktop_entry_exec(&text).as_deref(), Some(path));
        assert_eq!(exec_quote("a\"b\\c`d"), "\"a\\\"b\\\\c\\`d\"");
        assert_eq!(desktop_entry_exec("[Desktop Entry]\nName=x\n"), None);
    }

    #[test]
    fn ini() {
        let text = "[Windows]\nTitlebarDoubleClickCommand=Minimize\n\n[org.kde.kdecoration2]\nButtonsOnLeft=X\nButtonsOnRight[$e]=IA\n";
        assert_eq!(ini_value(text, "Windows", "TitlebarDoubleClickCommand").as_deref(), Some("Minimize"));
        assert_eq!(ini_value(text, "org.kde.kdecoration2", "ButtonsOnLeft").as_deref(), Some("X"));
        assert_eq!(ini_value(text, "org.kde.kdecoration2", "ButtonsOnRight").as_deref(), Some("IA"));
        assert_eq!(ini_value(text, "Windows", "ButtonsOnLeft"), None);
    }
}
