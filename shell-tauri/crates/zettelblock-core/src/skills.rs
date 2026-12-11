//! The agent skill (ARCHITECTURE.md 8.1): the app
//! (agentsInfo, agentConnect, the install option) and `zblock connect` write or
//! remove only SKILL.md in the skill folders of Claude Code, Codex, and
//! OpenCode. Each agent has its own copy.
//! A file without the marker belongs to the user and stays.

use std::fs;
use std::path::{Path, PathBuf};

use crate::error::ShellError;

/// The built-in skill text (the one source is agents/skills/zettelblock/SKILL.md).
const SKILL: &str = include_str!("../../../../agents/skills/zettelblock/SKILL.md");
/// Every skill file that Zettelblock writes holds this marker.
const MARKER: &str = "<!-- zettelblock-skill:";

/// The agents: id and display name.
pub const AGENTS: [(&str, &str); 3] = [("claude", "Claude Code"), ("codex", "Codex"), ("opencode", "OpenCode")];

/// The state of one agent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentInfo {
    pub id: &'static str,
    pub name: &'static str,
    /// The agent is on the PATH, or its home folder exists.
    pub detected: bool,
    /// The skill file of this agent exists.
    pub installed: bool,
    /// The skill file has the text of this version.
    pub current: bool,
    pub path: PathBuf,
}

pub fn skill_text() -> String {
    SKILL.replace("\r\n", "\n")
}

/// ZETTELBLOCK_AGENT_HOME (tests), else the home folder of the user.
fn home() -> PathBuf {
    if let Some(h) = std::env::var_os("ZETTELBLOCK_AGENT_HOME").filter(|h| !h.is_empty()) {
        return PathBuf::from(h);
    }
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var).map_or_else(|| PathBuf::from("."), PathBuf::from)
}

/// The SKILL.md that Zettelblock writes for the agent.
pub fn skill_path(agent: &str) -> PathBuf {
    let h = home();
    match agent {
        "claude" => h.join(".claude").join("skills").join("zettelblock").join("SKILL.md"),
        "codex" => h.join(".agents").join("skills").join("zettelblock").join("SKILL.md"),
        _ => h.join(".config").join("opencode").join("skills").join("zettelblock").join("SKILL.md"),
    }
}

fn agent_home(agent: &str) -> PathBuf {
    let h = home();
    match agent {
        "claude" => h.join(".claude"),
        "codex" => h.join(".codex"),
        _ => h.join(".config").join("opencode"),
    }
}

fn on_path(program: &str) -> bool {
    let Some(path) = std::env::var_os("PATH") else { return false };
    let names: Vec<String> = if cfg!(windows) {
        [".exe", ".cmd", ".bat", ""].iter().map(|e| format!("{program}{e}")).collect()
    } else {
        vec![program.to_owned()]
    };
    std::env::split_paths(&path).any(|dir| {
        let dir = PathBuf::from(dir.to_string_lossy().trim_matches('"'));
        names.iter().any(|n| dir.join(n).is_file())
    })
}

fn is_ours(path: &Path) -> bool {
    fs::read_to_string(path).is_ok_and(|t| t.contains(MARKER))
}

pub fn is_agent(id: &str) -> bool {
    AGENTS.iter().any(|(a, _)| *a == id)
}

/// The state of each agent.
pub fn agents() -> Vec<AgentInfo> {
    let skill = skill_text();
    AGENTS
        .iter()
        .map(|(id, name)| {
            let path = skill_path(id);
            let text = fs::read_to_string(&path).ok().map(|t| t.replace("\r\n", "\n"));
            AgentInfo {
                id,
                name,
                detected: on_path(id) || agent_home(id).is_dir(),
                installed: text.is_some(),
                current: text.as_deref() == Some(skill.as_str()),
                path,
            }
        })
        .collect()
}

/// Installs the skill for one agent in its own folder and returns the file.
pub fn install(agent: &str) -> Result<PathBuf, ShellError> {
    if !is_agent(agent) {
        return Err("agent must be claude, codex, or opencode.".into());
    }
    let target = skill_path(agent);
    write_skill(&target)?;
    Ok(target)
}

/// Writes the skill to `target`, unless a file of the user is there: then the error says so, with
/// its catalog key, the one that the app menu's file uses for the same text.
fn write_skill(target: &Path) -> Result<(), ShellError> {
    if target.exists() && !is_ours(target) {
        return Err(crate::i18n::keyed_error("native.app_menu.x_exists_and_was_not", vec![("", target.display().to_string())]));
    }
    Ok(write_atomic(target, &skill_text())?)
}

/// Removes the skill of one agent when Zettelblock wrote it. Returns the
/// removed file, or None when there was no own file.
pub fn remove(agent: &str) -> Result<Option<PathBuf>, String> {
    if !is_agent(agent) {
        return Err("agent must be claude, codex, or opencode.".into());
    }
    let path = skill_path(agent);
    if !is_ours(&path) {
        return Ok(None);
    }
    fs::remove_file(&path).map_err(|e| crate::error::io_message(&e))?;
    if let Some(dir) = path.parent() {
        let _ = fs::remove_dir(dir);
    }
    Ok(Some(path))
}

/// At start: rewrites each own skill file that is not current. Never adds a file.
pub fn refresh_installed() {
    let skill = skill_text();
    for (id, _) in AGENTS {
        let path = skill_path(id);
        if is_ours(&path) && fs::read_to_string(&path).map(|t| t.replace("\r\n", "\n")).ok().as_deref() != Some(skill.as_str()) {
            let _ = write_atomic(&path, &skill);
        }
    }
}

fn write_atomic(path: &Path, text: &str) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| crate::error::io_message(&e))?;
    }
    let temp = path.with_extension("md.tmp");
    fs::write(&temp, text).map_err(|e| crate::error::io_message(&e))?;
    fs::rename(&temp, path).map_err(|e| crate::error::io_message(&e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_skill_has_the_marker() {
        assert!(skill_text().contains(MARKER));
        assert!(!skill_text().contains('\r'));
        assert!(is_agent("opencode") && !is_agent("cursor"));
    }

    #[test]
    fn the_skill_names_every_public_error_code() {
        let skill = skill_text();
        let missing: Vec<&str> = crate::error::CODES.iter().map(|(_, code)| *code).filter(|code| !skill.contains(&format!("`{code}`"))).collect();
        assert!(missing.is_empty(), "agents/skills/zettelblock/SKILL.md names no `{missing:?}`: add each code with what an agent does about it");
    }

    /// A file of the user where the skill goes stays as it is. The error keeps its English text
    /// and has the catalog key, so the app shows it in the user's language.
    #[test]
    fn a_file_of_the_user_stays_and_the_error_has_its_key() {
        use crate::i18n::{Lang, localize_error_in, t_in};
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("SKILL.md");
        fs::write(&target, "mine\n").unwrap();
        let error = write_skill(&target).unwrap_err();
        let shown = target.display().to_string();
        assert_eq!(error.message, format!("{shown} exists and was not written by Zettelblock. Remove or rename it first."));
        assert_eq!(error.key, Some("native.app_menu.x_exists_and_was_not"));
        assert_eq!(localize_error_in(Lang::De, &error), t_in(Lang::De, "native.app_menu.x_exists_and_was_not").replace("{}", &shown));
        assert_eq!(fs::read_to_string(&target).unwrap(), "mine\n", "the user's file stays");
        // The skill's own file is written over.
        fs::write(&target, skill_text()).unwrap();
        assert!(write_skill(&target).is_ok());
    }
}
