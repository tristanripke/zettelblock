//! The command names of `zblock` (ARCHITECTURE.md 18.5).
//!
//! An AppImage has one entry point. Thus the app passes a call whose first
//! argument is one of these names to the `zblock` next to it, and
//! `Zettelblock-x86_64.AppImage open notes.md` works like `zblock open notes.md`.
//! A test in the `zblock` crate checks the list against its help text.

/// Every command of `zblock`, also `connect`, `mcp`, and `help`.
pub const COMMANDS: [&str; 26] = [
    "open", "new", "rename", "mode", "zoom", "settings", "tabs", "panes", "read", "save", "close", "theme", "width", "focus", "outline", "selection",
    "select", "scroll", "replace", "insert", "set-text", "set", "window", "connect", "mcp", "help",
];

/// The option with which `zblock` starts the app for an agent. The window then shows without the
/// keyboard focus, so a start does not take the keyboard from the program that the user works in.
/// The user's own starts never have it.
pub const BACKGROUND_ARG: &str = "--background";

/// True when the argument is a command of `zblock` (exact, lower case).
pub fn is_command(arg: &str) -> bool {
    COMMANDS.contains(&arg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commands() {
        assert!(is_command("open") && is_command("set-text") && is_command("mcp"));
        assert!(!is_command("/home/a/open") && !is_command("notes.md") && !is_command("Open") && !is_command("--version"));
    }
}
