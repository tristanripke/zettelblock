//! The agent skill in the app (ARCHITECTURE.md 8.1): the JSON of agentsInfo
//! and agentConnect. The work is in `zettelblock_core::skills`, which
//! `zblock connect` shares.

use std::path::PathBuf;

use serde_json::{Value, json};
use zettelblock_core::skills;

pub use zettelblock_core::skills::refresh_installed;

fn cli_path() -> String {
    let name = if cfg!(windows) { "zblock.exe" } else { "zblock" };
    crate::app_folder().map(|d| d.join(name)).unwrap_or_else(|| PathBuf::from(name)).to_string_lossy().into_owned()
}

/// The agentsInfo result.
pub fn agents_info() -> Value {
    let skill = skills::skill_text();
    // installed and current refer only to the agent's own file.
    let agents: Vec<Value> = skills::agents()
        .into_iter()
        .map(|a| json!({ "id": a.id, "name": a.name, "detected": a.detected, "installed": a.installed, "current": a.current, "path": a.path.to_string_lossy() }))
        .collect();
    let cli = cli_path();
    let agents_md = "## Zettelblock\n\nZettelblock, a markdown editor with live preview, runs on this computer. Use the `zblock` command line\nto show files to me and to edit files that I have open: `zblock open <file>`, `zblock read <file>`,\n`zblock replace <file> --old <file> --new <file>`. Text for edits comes from a file or stdin.\nRun `zblock help` for all commands.\n";
    let mcp_json = serde_json::to_string_pretty(&json!({ "mcpServers": { "zettelblock": { "command": cli, "args": ["mcp"] } } })).unwrap_or_default();
    json!({ "agents": agents, "cli": cli, "skill": skill, "agentsMd": agents_md, "mcpJson": mcp_json })
}

/// agentConnect: installs or removes the skill of one agent. Returns the path, or None.
pub fn connect(agent: &str, remove: bool) -> Result<Option<String>, zettelblock_core::error::ShellError> {
    let path = if remove { skills::remove(agent)? } else { Some(skills::install(agent)?) };
    Ok(path.map(|p| p.to_string_lossy().into_owned()))
}
