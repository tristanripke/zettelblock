//! The core of the Zettelblock shell (docs/ARCHITECTURE.md 18.2 and 18.3).
//!
//! No UI and no Tauri: files, encodings, file types, view modes, paths, the
//! watcher, settings, links, guards, tabs, and the control channel. The Tauri app in `app/` uses this crate.

pub mod cli;
pub mod closed_tables;
pub mod control;
pub mod desktop;
pub mod detached;
pub mod disk_sync;
pub mod document_file;
pub mod error;
pub mod file_types;
pub mod guard;
pub mod hunspell;
pub mod i18n;
pub mod keymap;
pub mod links;
pub mod package;
pub mod local_files;
pub mod palette;
pub mod panes;
pub mod paths;
pub mod permissions;
pub mod protocol;
pub mod rename;
pub mod settings;
pub mod settings_patch;
pub mod skills;
pub mod stale_webview;
pub mod sync;
pub mod tabs;
#[doc(hidden)]
pub mod testing;
pub mod theme_colours;
pub mod unsaved;
pub mod updates;
pub mod view_mode_store;
pub mod watcher;
