# End-to-end tests for the app, zblock, and the MCP server

This folder holds the end-to-end tests: they start the app and talk to it through the control
channel, `zblock`, and `zblock mcp`. The C# test is a file-based app, which .NET 10 runs with
`dotnet run <file>.cs`.

## Every test in the repository

| Folder | What it tests | Run |
|--------|---------------|-----|
| `web/test/` | The editor, its parts and the message contracts, without a browser (Vitest) | `npx vitest run` in `web/` |
| `web/harness/` | The editor's test page in a headless browser, with a fake Shell | `npm run harness` in `web/` |
| `shell-tauri/` | The Rust unit and contract tests of the Shell, `zblock` and the core | `cargo test --workspace` in `shell-tauri/` |
| `shell-tauri/tests/` | The app-level tests in Python: the live app, page and Shell, one script for each area | `python shell-tauri/tests/run_all.py` |
| `tests/` | The end-to-end tests of this folder: `shell.cs` and `e2e.py` | see below, or through `run_all.py` |

The no-window group also checks the macOS package declarations and the memory labels of the
performance report. `macos_package_test.py` checks the document types with the standard library
alone. Its Finder-record tests skip unless the packages of
`shell-tauri/scripts/macos-package-requirements.txt` are installed
(`pip install --require-hashes --only-binary=:all: -r`). The release package check mounts the DMG
read-only, parses its Finder layout records, and rejects a wrong window size, icon position, icon
size or background reference.

The tests that start the app use the Rust debug builds, so build those first. The app takes the
built page into its build:

```bash
cd web
npm run build
cd ../shell-tauri
cargo build -p zettelblock-app -p zblock
```

The builds land in `shell-tauri/target/debug/`, or in the `debug` folder of `CARGO_TARGET_DIR`
when that is set. The Python tests follow `CARGO_TARGET_DIR` too.

## Running the app-level tests together

`shell-tauri/tests/run_all.py` runs the Python scripts of `shell-tauri/tests/`, `tests/e2e.py`
and `tests/shell.cs`, each as a process of its own, and ends with a summary. Every script still
runs on its own as well, with the arguments that its header names. The tests come in groups:

| Switch | What runs |
|--------|-----------|
| (none) | The default group: every test that runs without the keyboard focus |
| `--no-window` | Only the tests that open no window, for a quick check |
| `--focus` | The tests and the blocks that need a focused window, with `ZB_TEST_FOCUS=1` |
| `--slow` | The updater tests, which build an app of their own with a test key |
| `--perf` | The performance test with a 1 MB file |
| `--install` | The installer test, `update_e2e.py` |
| `--list` | Prints the groups and their tests, and runs nothing |

On Windows, every test that opens a window runs inside `shell-tauri/tests/foreground_check.py`,
which starts it on a Windows desktop of its own (`zb-tests`). Every process that the test starts
inherits that desktop, so no window of a test can take the foreground of the person's desktop.
Only a run with `ZB_TEST_FOCUS=1` uses the person's desktop. Without it, `shell.cs` starts its app
only on `zb-tests`, and stops when it runs anywhere else or cannot read the name of its desktop.
The tests that use `shell-tauri/tests/zbtest.py` start their app only on `zb-tests` in the same way. The default group fails
as a whole when an app under test owned the foreground window at any moment. `tests/shell.cs` is skipped with a note when `dotnet` is not installed.

The focus group moves its windows and can send real key input, so it runs only while nobody uses
the computer, and `run_all.py` asks for the word `focus` before it starts.

The installer test changes the computer. It builds and installs a separate test copy,
"Zettelblock Update Test", into its own folder with an Apps entry, a Start menu entry and its own
registry keys. Then it updates and uninstalls the copy and checks that the normal install stayed
as it was, and its window takes the focus. Run it only on purpose and never as part of another
run. `run_all.py --install` prints what it changes, refuses while any Zettelblock runs, and asks
for the word `install` first.

The shared parts of these scripts live in `shell-tauri/tests/zbtest.py`: the paths of the builds,
the `PASS` and `FAIL` lines, the control channel client, and the start of the app in an instance
of its own. A test instance has a name that starts with `zbtest-`, and only the folders of such
an instance (its settings and its web view data) are deleted after a test.

Each test keeps its files in a work folder in the temporary folder: the Python scripts take one
from `zbtest.work_folder()` (in `zb-tests`), and the C# scripts remove theirs through
`client/WorkFolders.cs`. The folder goes when the test ends, also after a failed check or an
error, and the removal waits a moment for an app that still holds a file. Set `ZB_KEEP_WORK=1` to
keep it for debugging: a note then names it. A run that was killed cannot remove its folder, so
the next Python run removes the folders of runs that have ended.

## The tests of this folder

| File | What it checks | Run |
|------|----------------|-----|
| `shell.cs` | The app through the control channel, `zblock`, and `zblock mcp` (Windows). See the list below. | `dotnet run tests/shell.cs` |
| `e2e.py` | An MCP client like Claude Code: open, cursor, a disk edit from outside, `replace_text`, autosave with CRLF, the CLI | `python tests/e2e.py` |

`shell.cs` checks these areas:

- Settings, themes, zoom, the keymap, new tabs, rename, spell messages, the view state after a
  restart, and the agent permissions with their refusals.
- File types and view modes (section 17 of `docs/ARCHITECTURE.md`): the messages to the editor,
  `setViewMode`, the size limit, `viewModes`, rename, `zblock mode`, and `set_view_mode`.
- The settings popup in the web layer (section 19.5): `host`, `settingsChanged`, the settings
  chord, `shellCall` through ControlApi, the refused methods, `openExternal`, `agentsInfo`,
  `agentConnect`, and Esc.
- The CLI with the commands that match the MCP tools (section 8): `outline`, `selection`,
  `select`, `scroll`, `replace`, `insert`, `set-text`, `set`, and `focus`, with CRLF, a BOM,
  unicode, quotes, backticks, backslashes, and 300 KB on stdin.
- `zblock connect` in a temporary agent home (`ZETTELBLOCK_AGENT_HOME`).

Each test prints one `PASS` or `FAIL` line for each check, and exits with
code 1 when a check fails.

## Notes

- `shell.cs` runs its own instance with `ZETTELBLOCK_INSTANCE=dev`, and `e2e.py`
  with `ZETTELBLOCK_INSTANCE=e2e`. Each has its own control channel, settings,
  and web view data, so the tests do not touch an installed Zettelblock. Each test closes its
  instance at the end. `shell.cs` deletes the dev settings file at the start.
- Both tests start the app with `ZETTELBLOCK_NO_FOCUS=1`, so its window opens
  without the keyboard focus and is built so that it does not take it (ARCHITECTURE.md
  18.3.8), and typing in another window
  cannot reach the test documents. `document.hasFocus()` is then false, and the
  app refuses a window change that would take the focus (show, maximize,
  restore, minimize). `shell.cs` then checks that refusal instead of the
  window change. Set `ZB_TEST_FOCUS=1` for a run with the window focused, which
  checks the real window changes: run it before a release, with nobody
  typing, together with `shell-tauri/tests/placement.py`. Without `ZB_TEST_FOCUS=1`
  the window of the app under test opens on the test desktop, so it does not
  show on the person's screen.
- Start a run through
  `python shell-tauri/tests/foreground_check.py dotnet run tests/shell.cs`
  (or `python tests/e2e.py` in its place). It fails when the app under test owns the
  foreground window at any moment, or when the app records that its window
  took the foreground anyway (the focus guard). A failed run keeps its whole output
  in the temporary folder, and the last line names the file.
- `shell.cs` takes optional arguments: `-- <appDir> <cliDir> <workDir>`. The
  defaults are `shell-tauri/target/debug` for the app and `zblock`. The work
  folders go to `zettelblock-tests` in the temporary folder, and they go again
  when the test ends, unless `ZB_KEEP_WORK=1` keeps them.
- `e2e.py` takes `ZETTELBLOCK_APP_DIR` (the app folder) and `ZBLOCK` (the zblock
  program) to test other builds, for example a release build.
- The checks of the editor's test page run headless through `npm run harness`
  in `web/` (see the main README). Two of its groups measure frame times:
  `editBarSlideCheck` (the edit bar slides without a jump) and `bigTableCheck`
  (typing in a large table keeps up). Their results mean something only on an
  idle machine. With builds or other heavy work running, they fail without a
  fault in the editor, so judge them on a run where nothing else is busy.
  The same holds for the two measures of `shell-tauri/tests/notices_page.py`
  (the time to open the notices and the memory they add).
- `shell-tauri/tests/wire_golden.py` compares the replies of the running app
  with the golden files in the tree, so the app under test must be built from
  the same commit as those files. An older build fails on each reply that
  changed since.
- `client/` is the control channel client for the C# tests (this folder and
  `shell-tauri/tests/`): the pipe names, the method names, and the agent
  permission table with its refusal texts, which `web/test/contracts.test.ts`
  keeps equal to the app. Its `WorkFolders.cs` removes the work folders.
