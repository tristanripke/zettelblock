<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/hero-dark.svg">
  <img src="assets/readme/hero-light.svg" alt="Zettelblock">
</picture>

# Zettelblock

Zettelblock is a Markdown viewer and editor for Windows, macOS and Linux. You open a single
Markdown file, read and change it, and work on it in real time together with your AI agent,
with no project to set up first.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE.md)

**Website and download:** [zettelblock.app](https://zettelblock.app)

## What it does

- **Open single files.** Zettelblock opens any `.md` file from your file manager, with Ctrl+O (Cmd+O on a Mac), by drag and drop, or
  with `zblock open`, and each file opens in its own tab.
- **Live Markdown formatting.** Headings, lists, tables, code, math and callouts show
  their formatting while you write, and the Markdown marks appear only where your cursor is.
- **Work with your AI agent.** Your agent can open files, read and change the text, select
  and scroll. Its edits show at once, while your cursor and scroll position stay where they
  were, so you can edit together in real time or give your agent full control.
- **Take agent changes back.** "Undo agent change" takes back the newest change that an agent
  or another program made. Your own edits stay as they are. For older changes,
  the History of a tab lists each round of outside changes and can restore the text from
  before any of them. Edits made by you and the agent are tracked separately.
- **Beyond Markdown.** Plain text, logs and config files such as JSON, YAML, TOML, INI and
  XML open too, and CSV and TSV files show as a table that you can edit.
- **Tabs and panes.** You can split the window into panes and drag tabs between them. When
  you start Zettelblock again, your tabs open with the cursor on the line you left it.
- **Auto save.** Zettelblock saves 300 ms after you stop typing. If another program changes
  the file, the tab shows that change at once.
- **Themes.** There are four themes, each in light and dark, and you can choose the colours
  of links, headings and other parts of the text.
- **Private.** There is no account and no telemetry, and your files stay on your computer.
  Zettelblock goes online for only two things: to load a web image that a file links to,
  and to look for and download updates, as you set.

## Download

You can download Zettelblock from [zettelblock.app](https://zettelblock.app) or from the
[latest release](https://github.com/tristanripke/zettelblock/releases/latest) on GitHub.

| System | Download |
|--------|----------|
| Windows | Installer (`.exe`) |
| macOS | Disk image (`.dmg`) for Apple silicon or Intel |
| Linux | `.deb` and `.rpm` packages |

### Install

**macOS.** The Mac version has no Apple signature, so macOS asks you once to confirm it.
Open the disk image and drag Zettelblock to Applications before you start it for the first
time. When you then open it, macOS will say that it could not verify the app, which you can
confirm with "Done". In System Settings, under Privacy & Security, the Security part now has
an "Open Anyway" button, which you confirm with your password or Touch ID. After that,
Zettelblock opens normally, also after updates. On macOS 13 and 14 you can instead Control-click
Zettelblock in Applications and choose "Open" twice. Zettelblock runs on macOS 13 or later.

**Windows.** The installer sets up Zettelblock for your user and needs no administrator
rights. If SmartScreen shows "Windows protected your PC", select "More info" and then
"Run anyway". If Edge says that the file is not commonly downloaded, select "…", then
"Keep", "Show more" and "Keep anyway".

**Linux.** Install the packages with `sudo apt install ./zettelblock_amd64.deb` or
`sudo dnf install ./zettelblock-x86_64.rpm`.

To open `.md` files with a double-click, make Zettelblock the default app for them. On
Windows, right-click a file and choose "Open with", Zettelblock and "Always". On a Mac,
choose "Get Info", then Zettelblock under "Open with", and then "Change All".

## Your AI agent and zblock

Agents such as Claude Code, Codex and OpenCode control Zettelblock through the `zblock`
command line, which also starts Zettelblock when it is not running. So that your agent knows
the commands, install the Zettelblock skill once:

```bash
zblock connect --claude
```

The options `--codex`, `--opencode` and `--all` work in the same way, and Settings, Agents
does the same with one click. For chat apps that have no terminal, `zblock mcp` runs an
optional MCP server. Run `zblock help` to see every command.

On Windows, the installer puts `zblock` on the PATH (an install option, on by default),
so it works in any new terminal. The `.deb` and `.rpm` packages install it as
`/usr/bin/zblock`. On a Mac, `zblock` is not on the PATH by default, and you add it with:

```bash
sudo mkdir -p /usr/local/bin && sudo ln -sf /Applications/Zettelblock.app/Contents/MacOS/zblock /usr/local/bin/zblock
```

Under Settings -> Agent permissions, you can turn each agent action on or off. Note that an agent that has its own file tools can still
change files directly on disk.

## Build from source

Zettelblock is a Tauri v2 app. The repository has four main parts:

| Folder | What it holds |
|--------|---------------|
| `web/` | The editor and the window UI (TypeScript, CodeMirror 6, Vite) |
| `shell-tauri/app/` | The desktop app (Rust) |
| `shell-tauri/crates/zettelblock-core/` | Files, settings, tabs and panes, and the control channel |
| `shell-tauri/crates/zblock/` | The `zblock` command line and its MCP server |

### What you need

- Rust with rustup, Node.js 22 with npm, and Git. `shell-tauri/rust-toolchain.toml`
  names the Rust version, and rustup installs it during the first build.
- Windows: the Microsoft C++ Build Tools ("Desktop development with C++") and Git for
  Windows. WebView2 is already part of Windows 10 and 11. You may want to run the commands in Git Bash,
  because when WSL is installed, `bash` can start the WSL bash instead, and the installer
  step then stops with "rustc: command not found".
- macOS: the Xcode Command Line Tools (`xcode-select --install`).
- Linux (Ubuntu 22.04 or later):

  ```bash
  sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential libssl-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev file
  ```

### Build

The app includes the editor, so build the editor first, from the repository root:

```bash
cd web
npm ci
npm run build
```

Then start a development build of the app:

```bash
cd ../shell-tauri
npm ci
npm run dev
```

When you change files in `web/`, run `npm run build` there again so that the app picks up
the change. To make an installer, run the command of your system in `shell-tauri/`:

```bash
npm run bundle                         # Windows
npm run bundle -- --bundles app,dmg    # macOS
npm run bundle -- --bundles deb,rpm    # Linux
```

This also builds `zblock` and puts it next to the app. The output goes to
`shell-tauri/target/release/bundle/`:

- Windows: `nsis/Zettelblock_<version>_x64-setup.exe`
- macOS: `macos/Zettelblock.app` and `dmg/Zettelblock_<version>_<arch>.dmg`, for the
  architecture of your Mac
- Linux: `deb/` and `rpm/`

Builds that you make yourself are not signed, so Windows SmartScreen and macOS Gatekeeper
warn about them when you first open them.

### Tests

The unit tests run without a window:

```bash
cd web && npm test
cd ../shell-tauri && cargo test --workspace
```

### End-to-end tests

The end-to-end tests in `tests/` start the app and talk to it through the control channel,
`zblock` and `zblock mcp`. They use debug builds, which you build like this:

```bash
cd web
npm run build
cd ../shell-tauri
cargo build -p zettelblock-app -p zblock
```

Run them from the repository root:

| Test | Systems | Command |
|------|---------|---------|
| `tests/shell.cs` | Windows only. Needs .NET 10. | `dotnet run tests/shell.cs` |
| `tests/e2e.py` | Windows, macOS and Linux | `python tests/e2e.py` |

Because both tests open the real app window, they need a desktop session: a signed-in
Windows desktop rather than a service or a headless runner, and on Linux a display (X11 or
Wayland). Each test starts its own instance with `ZETTELBLOCK_INSTANCE` set, with its own
settings and data, so an installed Zettelblock stays untouched. For each check, the test
prints `PASS` or `FAIL`, and it stops with exit code 1 when a check fails.
[tests/README.md](tests/README.md) has the details.

## Licence

Zettelblock is free and open-source software under the [MIT License](LICENSE.md).
Third-party parts keep their own licences: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

### Maintenance and support

Zettelblock is my personal project, and I do not promise new versions, new features, bug
fixes or support. The licence excludes warranty and liability as far as the law allows,
and duties that the law sets stay unaffected, for example the duty to fix security
vulnerabilities.

### Name and logo

The licence covers the software, not the name "Zettelblock" or the leaf logo. If you share
a changed version, please give it a different name, and do not suggest that it is the
original Zettelblock or that it comes from me.

## Support Zettelblock

If you're enjoying Zettelblock, you can say thanks by buying a digital thank-you note.
Zettelblock is free. The note is no licence and adds no features. See
[zettelblock.app/support](https://zettelblock.app/support/).

Does your company want to show its support on that page? Write to me at
[sponsor@zettelblock.app](mailto:sponsor@zettelblock.app) to talk about the details.

## Contributing

Pull requests and issues are welcome. I do not promise to review, answer or merge
them. Contributions come under the [MIT License](LICENSE.md), with a sign-off line
in each commit ([Developer Certificate of Origin](https://developercertificate.org/)).
The details are in [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, see
[SECURITY.md](SECURITY.md) and do not open a public issue.

---

[Legal notice](https://zettelblock.app/imprint/) ·
[Privacy](https://zettelblock.app/privacy/)
