//! The palette that the editor sends with the "palette" message (ARCHITECTURE.md
//! 11.3). The editor owns all color values. The
//! Shell keeps the last palette in settings.json, so the chrome has the
//! right colors at start.

use serde::{Deserialize, Serialize};

/// The colors of the Shell chrome for one theme and one mode. Each value is "#rrggbb".
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ChromeColors {
    pub surface: String,
    pub strip: String,
    pub strip_hover: String,
    pub text: String,
    pub text_muted: String,
    pub border: String,
    pub accent: String,
}

impl ChromeColors {
    pub fn is_valid(&self) -> bool {
        [&self.surface, &self.strip, &self.strip_hover, &self.text, &self.text_muted, &self.border, &self.accent]
            .iter()
            .all(|c| parse_color(c).is_some())
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PaletteTheme {
    pub name: String,
    pub label: String,
    pub light: ChromeColors,
    pub dark: ChromeColors,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PaletteColor {
    pub name: String,
    pub label: String,
    pub light: String,
    pub dark: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Palette {
    pub themes: Vec<PaletteTheme>,
    pub colors: Vec<PaletteColor>,
}

impl Palette {
    /// Reads a "palette" message. None when it has no valid theme.
    pub fn from_message(message: &serde_json::Value) -> Option<Palette> {
        serde_json::from_value::<Palette>(message.clone()).ok()?.sanitized()
    }

    pub fn find_theme(&self, name: &str) -> Option<&PaletteTheme> {
        self.themes.iter().find(|t| t.name == name)
    }

    /// A copy without bad or repeated entries, or None when no valid theme stays.
    pub fn sanitized(&self) -> Option<Palette> {
        let mut themes: Vec<PaletteTheme> = Vec::new();
        for t in &self.themes {
            if t.name.trim().is_empty() || !t.light.is_valid() || !t.dark.is_valid() || themes.iter().any(|x| x.name == t.name) {
                continue;
            }
            let label = if t.label.trim().is_empty() { t.name.clone() } else { t.label.clone() };
            themes.push(PaletteTheme { label, ..t.clone() });
        }
        let mut colors: Vec<PaletteColor> = Vec::new();
        for c in &self.colors {
            if c.name.trim().is_empty() || parse_color(&c.light).is_none() || parse_color(&c.dark).is_none() || colors.iter().any(|x| x.name == c.name) {
                continue;
            }
            let label = if c.label.trim().is_empty() { c.name.clone() } else { c.label.clone() };
            colors.push(PaletteColor { label, ..c.clone() });
        }
        (!themes.is_empty()).then_some(Palette { themes, colors })
    }
}

/// Parses "#rrggbb" into (r, g, b).
pub fn parse_color(text: &str) -> Option<(u8, u8, u8)> {
    let hex = text.strip_prefix('#')?;
    if hex.len() != 6 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let rgb = u32::from_str_radix(hex, 16).ok()?;
    Some(((rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn chrome(c: &str) -> serde_json::Value {
        json!({ "surface": c, "strip": c, "stripHover": c, "text": c, "textMuted": c, "border": c, "accent": c })
    }

    #[test]
    fn sanitize_drops_bad_and_repeated_entries() {
        let message = json!({
            "type": "palette",
            "themes": [
                { "name": "zettelblock", "label": "", "light": chrome("#ffffff"), "dark": chrome("#000000") },
                { "name": "zettelblock", "label": "Again", "light": chrome("#ffffff"), "dark": chrome("#000000") },
                { "name": "bad", "light": chrome("white"), "dark": chrome("#000000") },
            ],
            "colors": [ { "name": "blue", "light": "#0000ff", "dark": "#8888ff" }, { "name": "x", "light": "#12", "dark": "#000000" } ],
        });
        let palette = Palette::from_message(&message).unwrap();
        assert_eq!(palette.themes.len(), 1);
        assert_eq!(palette.themes[0].label, "zettelblock", "an empty label becomes the name");
        assert_eq!(palette.colors.len(), 1);
        assert!(Palette::from_message(&json!({ "themes": [] })).is_none());
        assert_eq!(parse_color("#ff8000"), Some((255, 128, 0)));
    }
}
