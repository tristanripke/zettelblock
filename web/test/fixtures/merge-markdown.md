<!-- Test data of web/test/merge.test.ts: real markdown, a fixed copy of the start of docs/ARCHITECTURE.md and of tests/README.md, so the test reads the same text in every tree. -->

# Zettelblock architecture

Zettelblock is a markdown viewer and editor for Windows, macOS, and Linux. It
shows markdown as live preview, which means that the text is styled and the
markdown syntax appears only on the line that holds the cursor. You and AI
agents edit the same files at the same time, and changes from either side
appear at once while your cursor and scroll position stay where they are.

**Name.** Users, agents, and the system see only Zettelblock: the app
`Zettelblock.exe` (Windows), the command `zblock`, the MCP server
`zettelblock`, and the lowercase id `zettelblock` in internal names. The default
theme is called `blatt`. The internal names use Zettelblock too, as in the
debug handle `window.zettelblock` and the CSS classes with the prefix `zb-`
(for example `zb-view` and `--zb-column`).

## Contents

Sections 1 to 17 describe the app and its behavior, section 18 the Shell on
each system with the installers and the release, section 19 the window UI
that the web layer draws, and section 20 the UI language.

1. [Goals](#1-goals)
2. [Parts](#2-parts)
3. [Document lifecycle](#3-document-lifecycle)
4. [Shell behavior](#4-shell-behavior)
5. [Editor (web)](#5-editor-web)
6. [Messages between Shell and Editor](#6-messages-between-shell-and-editor)
7. [Control channel (Shell and zblock)](#7-control-channel-shell-and-zblock)
8. [CLI (`zblock`)](#8-cli-zblock)
9. [Install](#9-install)
10. [Tests](#10-tests)
11. [Settings, themes, colors, zoom, spell
    check](#11-settings-themes-colors-zoom-spell-check)
12. [Table editor](#12-table-editor)
13. [Remappable shortcuts](#13-remappable-shortcuts)
14. [New tabs and renaming](#14-new-tabs-and-renaming)
15. [Restore scroll and cursor
    positions](#15-restore-scroll-and-cursor-positions)
16. [Spell check](#16-spell-check)
17. [File types and view modes](#17-file-types-and-view-modes)
18. [Cross-platform shell (Tauri)](#18-cross-platform-shell-tauri)
19. [Web-layer window UI](#19-web-layer-window-ui)
20. [UI language](#20-ui-language)

## 1. Goals

1. Open one or more `.md` files, each of which opens as a tab in the window top
   bar like a browser, and let a second launch add tabs to the running window.
2. Show live preview: GFM, callouts, wikilinks, YAML frontmatter, and
   `$math$`.
3. Save automatically about 300 ms after the user stops typing, while Ctrl+S
   saves at once.
4. Show changes that other programs (agents) write to disk at once, without a
   jump of the cursor or the scroll position.
5. Let agents control the app through the `zblock` command line. `zblock`
   starts the app when the app is not running. An optional MCP server
   (`zblock mcp`) serves apps without a terminal.
6. Support light mode and dark mode, with a default that follows the system.
7. Open plain text, logs, data and config files, and CSV files too, each in
   a view mode that the user can change (section 17).

## 2. Parts

The system has four parts, and each part has one job.

Three words name the web side. The web layer is everything in `web/`. The
Editor is the part of it that holds and shows the document text, and the page
is the web layer as the Shell sees it, loaded in the webview. The control
channel is the connection through which `zblock` (and a second start of the
app) reaches the running app: a named pipe on Windows and a Unix domain
socket on macOS and Linux.

| Part | Folder | Output | Job |
|------|--------|--------|-----|
| Editor and window UI | `web/` | `web/dist/` (built files) | CodeMirror 6 live preview with one editor view per tab, the merge of disk changes, and the tab strip, menus, dialogs, and Settings (section 19) |
| Shell | `shell-tauri/app/` | `Zettelblock.exe` (Windows), `Zettelblock.app` (macOS), `zettelblock` (Linux) | Window, webview host, disk read/write/watch, control channel server (section 18) |
| Core | `shell-tauri/crates/zettelblock-core/` | Rust library | Settings, agent permissions, keymap, file types, and the control channel, shared by the Shell and zblock |
| CLI | `shell-tauri/crates/zblock/` | `zblock` (console) | Command line for scripts, and `zblock mcp` (MCP stdio server) |

```
 MCP client  ──stdio MCP──▶ zblock mcp ─┐
 agents, shell ──────────▶ zblock open ─┤  control channel (JSON lines):
 "Open with" ────────────▶ Zettelblock ─┤  a named pipe on Windows, a socket else
                                        │  (second instance forwards and exits)
                                        ▼
                               Zettelblock (Tauri Shell)
                       ┌────────────────┴───────────────────┐
             files, watcher, autosave             one webview
             settings, control channel  ◀──IPC──▶  Editor and window UI
                                                   one EditorView per tab
```

### 2.1 Ownership rules

These rules keep the design easy to reason about.

- **The Shell owns the disk.** Only the Shell reads, writes, and watches files.
- **The Editor owns the text in memory.** Only the Editor changes document
  text, and agent edits that come through the control channel go into the
  Editor as CodeMirror transactions, so the cursor, the scroll position, and
  undo history stay correct.
- **The Editor merges.** The Editor knows the unsaved local text, so it does the
  three-way merge when the disk changes.
- **One webview for all tabs.** The Editor keeps one `EditorView` per tab in its
  own hidden `<div>`, and a tab switch shows a different `<div>`, so each tab
  keeps its own scroll position, selection, and undo history with no extra
  code.

## 3. Document lifecycle

### 3.1 Open

1. The Shell reads the file and records its encoding (UTF-8 with or without
   BOM) and its line ending (CRLF or LF). A file with mixed line endings
   counts as CRLF when most of its line breaks are CRLF, else as LF.
2. The Shell converts CRLF to LF and sends `open` to the Editor.
3. The Editor creates an `EditorView` and stores `base = text`.
4. The Shell starts a file watcher (the `notify` crate) on the folder of the
   file.

### 3.2 Local edit and autosave

1. While the user types, the Editor waits 300 ms after the last change.
2. The Editor then sends `changed` with the full text, a `seq` that counts the
   `changed` messages of the tab, and the `version` of the last disk text it
   merged. `base` stays the last text the disk is known to hold and becomes the
   sent text only when the Shell answers `written` for that `seq`, so a refused
   or failed write never counts as saved (`web/src/savesync.ts`). A host
   without `writeAcks` in `host` gets no
   `seq`, and there the Editor sets `base = text` when it sends.
3. The Shell checks the `changed` before it writes
   (`DiskSync::on_editor_changed`):
   1. When the `version` is older than the Shell's version of the tab, the
      Editor has still to merge the newest disk text and that `external` is on
      its way, so the Shell writes nothing and sends nothing, and the Editor
      sends its merge.
   2. When the disk holds a text that the Shell neither wrote nor sent, another
      program changed it and the watcher has still to report it. The Shell then
      writes nothing, takes that text, and sends `external` with a new version,
      which makes the late watcher event an echo. This check also runs for an
      Editor without `seq` and `version`.
   3. Otherwise the Shell converts LF to the original line ending, writes the
      file with the original encoding (atomically, section 18.3.1), stores
      `lastWritten = text`, and answers `written` with the `seq`, or
      `writeFailed`.
   While the file is deleted on disk, the text waits (`pending_text`) with its
   `seq`, and when the file comes back and the Shell writes it, `written` names
   that `seq`. A reloaded page starts its `seq` at 1 again, so the Shell forgets
   the old ones when it sends `open`. A save that the Shell does itself (a
   close, a quit, Save) has no `seq` and gets no `written`.
4. The watcher event that this write causes reads text equal to `lastWritten`,
   so the Shell ignores it.

Two rules protect the text when the write fails (the write itself is
atomic):

- **The room comes first** (the in-place fallback of section 18.3.1). Before
  the Shell writes a longer text in place, it sets the new file length, which
  reserves the space on NTFS. On a full disk this step fails before any old
  byte changes, so the file keeps the old text.
- **A failed save stays dirty.** The Editor clears its dirty flag only on
  `written`, so when the write fails (a read-only file, a full disk) and the
  Shell answers `writeFailed`, the tab keeps its dot and an agent's `read`
  reports `dirty: true`. The Editor then sends the text again after 2, 4, 8 … s
  (at most 60 s), and at once on `flush`. `TabInfo.dirty` stays true too,
  because the text differs from the file (section 7).

Untitled tabs (Ctrl+N) have no file, so they do not autosave to one. Ctrl+S on
an untitled tab opens a Save As dialog, and after that autosave runs.

**The text of an untitled tab lives in the app's state.** There it survives
both a restart of the app and a shutdown of the computer.

- **Storage.** `zettelblock_core::unsaved` keeps one file `<key>.json` (name,
  mode, text) in the folder `unsaved` beside `settings.json`, so each instance
  has its own. The page sends `changed` with the autosave delay, also for an
  untitled tab. The write is atomic, because the text goes to a temporary file
  that is flushed to the disk and then renamed, and neither the log nor
  `settings.json` ever gets the text. On Unix the folder is 0700 and the files
  0600, while on Windows they have the rights of the user's profile, like the
  settings.
- **The tab list.** `settings.tabs`, `activeTab`, the panes and the view states
  name the tab `unsaved:<key>`, and at start the tabs come back with text,
  name, mode, order, pane and cursor. A copy that the settings do not name (a
  crash) joins the active pane, while a copy that cannot be read stays in the
  folder and is skipped.
- **Undo and History do not persist**, so after a restart, undo starts fresh.
- **The dot.** The dot shows only when there is text that is not saved, which
  is why `TabInfo.dirty` is true for an untitled tab with text until it is
  saved, also after the copy is written.
- **Empty.** An empty tab has no dot and no copy, and emptied text removes
  both. An empty tab does not come back at the next start, and it closes with
  no question.
- **Close.** The user's close of an untitled tab with text always asks
  (`unsavedClose`): Ctrl+W, the tab's close button, Close other tabs, and the
  last tab. Save moves the text to a real file and deletes the copy, Don't save
  deletes it, and Cancel keeps it. A close by an agent (`zblock close`, MCP
  `close_tab`) is refused with an error and opens no dialog. This also holds
  for a tab that held text and is empty now, so emptying it first is no way
  around it, and only a tab that never held text closes for an agent. If the
  page does not answer, the stored text decides, so a hung page never counts
  as empty.
- **Quit and shutdown ask nothing.** The Shell stores the last text and exits,
  and the tabs come back. Text typed in the last moment before a crash (the
  autosave delay, 300 ms) can be lost.
- **Recovery copies.** A file tab whose text cannot reach its file is never
  dropped, because the Shell keeps the text of a failed write (`pending_text`,
  as for a deleted file). At quit, when the file was deleted or the last write
  fails, the text goes into this store as a recovery copy (`recoveredFrom`: the
  old path), and it comes back at the next start as an untitled tab named
  after the file, with the dot. Save As offers the old name and, when it still
  exists, the old folder. A page that does not answer at a quit or a close
  gives the text the Shell kept. An agent's close of a tab whose file was
  deleted and that has text is refused, as for an untitled tab, and an agent's
  close after a failed write is refused too. The log names the path, never the
  text.
- **Uninstall.** On Windows, the uninstaller's "delete the application data"
  box removes the folder with the settings and the copies. Without it they
  stay and a new install restores them, while Linux and macOS packages leave
  them in place.

### 3.3 Disk change from another program

1. The watcher reports Changed, Created, or Renamed (to the tab's file name).
   Because agents often write a temp file and rename it, all three events
   count.
2. The Shell waits 75 ms (debounce) and then reads the file, and if the file is
   locked, it tries again up to 10 times, 50 ms apart.
3. If the text equals `lastWritten` or the last text sent to the Editor, the
   Shell ignores it, and otherwise it sends `external` to the Editor.
4. The Editor merges. `external` carries a `version`, which counts the disk
   texts the Shell sent for the tab, and `ackSeq`, the last `seq` the Shell
   wrote before it. The merge base is the text of `ackSeq` while the Editor
   still holds it, else `base`. Texts sent before this `external` are
   forgotten, because the Shell refuses a `changed` with an older `version` and
   the Editor sends the merge with the new one.
   - If the editor text equals the merge base (no unsaved edits), the Editor
     applies the minimal diff from the editor text to the disk text as one
     transaction.
   - If not, it does a three-way merge (`web/src/merge.ts`) and applies the
     minimal diff from the editor text to the merged text as one transaction.
     The merge compares the editor text with the disk text, lines first and
     then the characters of the changed lines, so a text that both sides hold
     lands in the result once, also when both added the same text. Each place
     where the two texts differ is looked up in the merge base twice, through
     the editor's changes and through the disk's. When only the disk changed
     the place, the disk text applies, and when only the editor changed it,
     the editor text stays. When both changed it and one side's text holds
     all that the other side added, the longer text applies. In a block of
     changed lines, each line is paired with its new form before its
     characters are compared. A run of only added or only removed lines moves
     up as far as equal lines allow, so every diff of the merge puts a new
     paragraph next to a blank line at the same spot. A block that the disk
     rewrote, too large to pair line by line, is one place.
   - It sets `base = disk text` and, if the merged text differs from the disk
     text, schedules an autosave.
   - A place that both sides changed in different ways keeps the editor text.
     Edits that touch count as one place: when the editor deletes X in "AXB"
     while the disk turns B into C, the editor text "AB" stays. A place that
     repeated text makes unclear keeps the editor text too: two equal lines
     that the two look-ups find in different spots, or a change that adds or
     removes a copy of the line next to it, since that may be a moved line.
     The edit bar then says how many disk changes were not applied and offers
     "Use the disk version", which takes the disk text as a user edit (Ctrl+Z
     takes it back).
   - Some edits leave no trace in the three texts, because two different true
     histories give the same merge base, editor text and disk text. When a
     side drops a line and adds the same line back in its place, the text
     there is the base text, and the merge takes it as unchanged.
   - The merge runs on the page's main thread and works for at most 750 ms.
     When that time is spent, the editor text stays and the bar counts one
     conflict, so a merge never holds up the window for longer.
5. Changed ranges flash with a soft highlight that fades in 2 s (the setting
   `flashSeconds`, section 3.5), so the user sees what the agent changed.

A minimal diff (common prefix and suffix, or diff-match-patch for larger
changes) keeps CodeMirror's position mapping correct, and through the mapping
CodeMirror keeps the cursor in place and the scroll anchor on the visible
content. Never replace the whole document.

### 3.4 Delete and recreate

If the file disappears, the tab shows a "Deleted on disk" badge and keeps the
text, and autosave stops for that tab. If the file appears again, the Shell
treats it as a disk change (section 3.3) and clears the badge.

### 3.5 Undo agent change and the history

Zettelblock has an "Undo agent change" command apart from the user's Ctrl+Z,
and a short local history of the file before each agent edit. The code is in
the web layer: `web/src/outside.ts` (no DOM, with Vitest), `web/src/doc.ts`,
and `web/src/ui/history.ts`.

- **Outside changes.** Agent edits through zblock and changes on disk both
  count, because agents also change files with their own tools and these arrive
  as disk changes (section 3.3), so the command covers them too. The edit bar
  and the History list name the kind: "An agent" or "A program on disk". These
  changes stay out of the user's undo history, so Ctrl+Z and Ctrl+Y work as
  usual.
- **Undo agent change** (Ctrl+Alt+Z, macOS Cmd+Option+Z) takes back the
  newest outside change of the tab. Each outside change keeps its inverse,
  which every edit after it (by the user or from outside) maps, so the command
  keeps the edits that came after it. Repeat it for older changes, from the
  newest to the oldest. **Redo agent change** (Ctrl+Alt+Shift+Z) does a change
  again, and a new outside change ends the redo chain while a user edit does
  not. The text of an undone change flashes and the view scrolls to it. The
  undo is a user edit for autosave, but it does not go into the Ctrl+Z
  history. A tab keeps the last 100 steps.
- **Conflicts.** If an edit after the outside change changed the text that it
  wrote, or deleted across the place where it deleted text, the change cannot
  be undone on its own, although edits right at its edges are fine. In that
  case the command opens the History list with a note that says so.
- **Rounds.** Outside changes of the same kind less than 5 s apart, with no
  user edit between them, form one round, which keeps the text from before it
  and after it. A tab keeps the last 20 rounds and at most 20 million
  characters of round text, in memory only, so nothing goes to disk, to the
  Shell, or to the network. The rounds go when the tab closes or Zettelblock
  closes, and both Reopen closed tab and the next start open the file with an
  empty history. The History list says so: "The history is in memory only: it
  clears when you close the tab or Zettelblock."
- **The edit bar.** After an outside round, a bar at the top of the view says
  who changed the file and when, with the lines added and removed, and has
  the buttons "Undo agent change", "History", and close. Close hides it until
  the next outside round, and after an undo, a redo, or a restore, the bar
  says what happened.
  - **Place.** The bar is a top panel of the view, so it takes its row under
    the tabs, below the notice of a large file and above the Find bar, which
    stays right above the text it searches. It pushes the text down by its
    height, which is an exception to the scroll rule (section 5).
  - **Slide.** The bar grows from 0 to its height when it shows and shrinks
    back when it goes, in 180 ms with a soft start and a calm end, so the
    text eases instead of jumping (`slideBar` in `doc.ts`, the Web Animations
    API on its height, padding and bottom border). The slide starts in the
    same task as the change, so no frame shows the bar at full height first,
    and a change during a slide carries on from the height the bar has at
    that moment. CodeMirror sees the scroller resize at each frame and
    measures again, which keeps the caret, the selection and the highlight
    of the change on their text. With `prefers-reduced-motion` the bar shows
    and goes at once.
  - **Narrow panes.** The bar keeps one row at every width, so a narrow pane
    (down to 170 px) pushes the text down no
    further than a wide one. The message takes only the room the buttons
    leave and ends with an ellipsis, and when even that is not enough, the
    buttons shrink with an ellipsis too while the close button keeps its
    size. Screen readers still get the full texts, and a hover shows them
    (`title`).
  - **Check.** `editBarSlideCheck` fails when a frame moves the text by more
    than half the bar, when the text does not end one bar height lower and
    come back when the bar closes, or when the scroll position or the caret
    moves.
- **The History list** (the bar, the editor menu, the tab menu, or the key
  action `agentHistory`, which has no default chord) shows the rounds of the
  tab, newest first, with the time, the kind, the number of changes, and the
  lines added and removed. The selected round shows its diff (the changed
  lines with three lines of context). "Restore the text from before" puts back
  the text from before that round, and because the restore is a user edit in
  the Ctrl+Z history, Ctrl+Z takes it back. Esc and Close close the list, and
  the focus goes back to the text.
- **Menus.** The editor menu and the tab menu (Tauri) have "Undo agent
  change", "Redo agent change" (with their chords), and "Agent history...".
- **Agents cannot trigger them.** There is no zblock command, MCP tool, or
  control method for them. The macOS menu may send them as `command` (section
  19.4), which only the user starts, and an agent can rebind their keys only
  with the Agent permission for keyboard shortcuts, which is off by default
  (section 8.2).
- **The highlight.** The setting `flashSeconds` (section 11.6) holds the
  duration, which is 0 (off), 1, 2, 3, or 5 seconds with a default of 2, and
  the Advanced area of Settings, Appearance (section 19.5) has one row for it
  with these five choices. The same duration applies to every highlight: agent
  edits, disk changes, Undo agent change, Restore, and table cells. The Shell
  sends the value in the `settings` message, and `web/src/flash.ts` sets the
  CSS variable `--zb-flash-duration` for the fade and removes the highlight 100
  ms after the fade ends. With 0, no highlight shows. The color is the key
  `flash` of the setting `colors` (section 11.6): "Theme" (null, the default)
  keeps the theme color `--flash`, while a named color sets `--flash` to its
  see-through variant (`--c-<name>-hl`, the same as the Highlight element).
  These variants have their own light and dark values, so the text stays
  readable in both modes, and the Advanced area has a second row for the color.

## 4. Shell behavior

This section covers what the Shell does on every system. Section 18 says how
the Tauri shell does it, and section 19 describes the window UI in the web
layer (the tab strip, the menus, the dialogs, and Settings).

**One contract.** New behavior goes into the web layer and the shared
contracts, and the Shell gets its side. The web tables in
`web/src/ui/settings/model.ts` are the contract (the permission rows, the
default-off set, the refusal texts, the settings keys, the color keys, and
the keymap actions), and `web/test/contracts.test.ts` compares them with the
Rust code and with the test library of `tests/shell.cs`.

- **Shape.** Tabs have a corner radius of 8 px (top corners only), and
  buttons, menus, and dialogs have one of 6 px, so none of them is
  pill-shaped.
- **Tabs.** The title is the file name, a dot shows unsaved edits, and a
  middle-click closes the tab. Drag a tab to reorder it (section 19.10). A `+`
  button makes a new tab, and the tooltip shows the full path (section 19.2).
- **Shortcuts.** Ctrl+N new, Ctrl+O open, Ctrl+S save, Ctrl+Shift+S save as,
  Ctrl+W close, Ctrl+Tab and Ctrl+Shift+Tab switch, Ctrl+1..9 go to tab,
  Ctrl+Shift+T reopen closed tab (macOS: Cmd, section 18.3.8). The webview
  receives the keys, so the Editor forwards the Shell chords to the Shell with
  `shortcut` (section 13).
- **Theme.** The modes are `system`, `light`, and `dark`. With `system`, the
  Shell follows the light or dark mode of the system and sends `theme` to the
  Editor.
- **Settings.** `%APPDATA%\Zettelblock\settings.json` on Windows (section 18
  names the folders of macOS and Linux) holds the settings of section 11.6, the
  window placement, and the open tab paths, which are restored at start.
- **Single instance.** At start, the Shell tries to connect to the control
  channel. If a server answers, it sends `open` with its file arguments and
  exits, and otherwise it becomes the server.
- **Links.** A wikilink `[[Name]]` or `[[Name|alias]]` or `[[Name#Heading]]`
  leads to a search for `Name.md` in the folder of the current file and then
  in its subfolders (depth 3), and the file opens in a new tab. If no file
  exists, it is created next to the current file. Relative `.md` links open in
  a tab, and `http(s)` links open in the default browser.
- **Local images.** The Shell serves local files to the page on a file URL
  base, which it sends in `host` (`fileUrlBase`, section 18.3.6), and the
  Editor turns relative image paths into such URLs with the folder of the
  document.
- **File association.** The installer adds Zettelblock to the "Open with"
  list for `.md`, `.markdown`, and the other types of section 17 (18 for each
  system), but Windows lets only the user pick the default app.

## 5. Editor (web)

- The editor is built with Vite + TypeScript + CodeMirror 6, and its built
  files go to `web/dist/`, where the Tauri build takes them in (`frontendDist`,
  section 18). There is no CDN: all assets (KaTeX fonts too) are local, so the
  app works offline.
- **Scroll rule.** The view of a document moves only by the user scrolling
  (wheel, scrollbar, keys like Page Down), by an agent's scroll request
  (`scroll`, an `open` at a line), and by the smallest step that keeps the
  caret visible after the user's own editing or arrow keys. Commands whose
  purpose is to go somewhere (Find, a link to a heading) count as the user's
  own. There are a few exceptions: Undo agent change and Redo agent change
  center the changed text, Restore and Use disk version bring the restored text
  into view, a growing file in plain mode follows its end while the user is at
  the end, and the edit bar slides the text down by its height when it shows
  and back up when it goes (section 3.5). Nothing else scrolls, whether it is a
  table redraw, a cell open or close, the write-back of a cell, a spelling fix,
  autosave, a disk change, the Render HTML switch, or a theme, font or zoom
  change. Layout changes keep the same content in view (`scrollSnapshot`), and
  a position inside a table never scrolls to the far edge of the table block
  (section 12.1).
  - **How a table edit could move the view** (for example, Backspace in row
    14 or below of a 73-row table could jump to the end of the document). A
    change to the table text makes a new table widget, and until its next
    measure, CodeMirror's height map counts the widget's `estimatedHeight`,
    which at 38 px a source line comes to 2,846 px for a table drawn
    38,212 px tall. CodeMirror then picks the block at the top of the view to
    hold still (`scrollAnchorAt`), and with the view below 2,846 px of the
    table, that block is the line after the table, at its estimated place.
    After measuring the real height, CodeMirror moves the view by the
    difference (31,890 px) to keep that line in place.
  - **The guard.** Each table widget gives its last drawn height as the
    estimate (`DocContext.tableHeights`, written on each size change of the
    drawn table), so the height map never shrinks a table while its text
    changes, the anchor stays inside the table, and nothing moves. The scroll
    handler of the tables (`tableScroll`) also never moves the view while the
    caret of the open cell, or a tall cell, shows. This is checked by
    `tableScrollRuleCheck` (a table of tall rows at 175 %, rows 2, 14, 35 and
    66, every kind of edit).
- **Selection highlight.** The main view draws its own selection layer
  (`md/selection.ts`), which looks like a native selection: each row of text is
  highlighted from its first to its last selected letter, a list line from
  after its bullet, a selected line break adds a short mark after the text, an
  empty line gets nothing, and a selected block widget (a table, an HTML block)
  is covered whole. CodeMirror's own layer takes the edges of every line from
  the first line element on the page, so a list line there moves them. The cell
  editors of tables use the same layer, because CodeMirror's fills each wrapped
  row of a cell to its right edge, while `drawSelection()` still draws the
  cursor. Because the layer lies below the text, text with a background of its
  own (a code block line, inline code, a highlight) would hide it, so the
  selected part of such text also gets a mark in the selection color
  (`selectionOnBackground` in the same module), computed only for the visible
  part of the selection. `selectionOnBackgroundCheck` and `selcheck.mjs` check
  it. The browser's own (blue) selection never shows in a document. CodeMirror
  hides it only in text lines, so a rule in `styles.css` hides it in drawn
  blocks too (a table crossed by a main selection), and one in `table.css`
  hides it in the open cell, since CodeMirror gives a focused element inside
  the main text the browser's color and the cell editor is such an element.
  Text fields keep their own. This is checked by `web/harness/selcheck.mjs`
  (real mouse and key input, blue pixels counted in screenshots).
- **Live preview.** Decorations come from the Lezer markdown syntax tree.
  Syntax marks hide when the selection does not touch the line (inline marks)
  or the block (tables, math blocks, frontmatter, code fences). Block widgets
  come from a `StateField`, because CodeMirror does not allow block replace
  decorations from a view plugin.
  - Headings are sized in clear steps (h1 about 1.8em down to h6 1em), with
    the `#` hidden.
  - Bold, italic, strikethrough, inline code, and highlight `==x==` render as
    formatting.
  - Links show only the label, and a click opens them, as does Ctrl+click.
  - Images render below the line.
  - Lists show bullet glyphs, and task items render as checkboxes that toggle
    the text `[ ]` / `[x]`.
  - **List indent.** A list line has a hanging indent, so a wrapped line starts
    under the first character of the item text, for bullets, numbers, and
    tasks, at every level, also in a quote or a callout. The nesting level sets
    the indent (1.75 em a level), not the spaces of the source, which are
    hidden before the mark. The mark and its space sit in a box of a fixed
    width (1.4 em, 1.6 em for a task box), and the line moves its first visual
    line back by that width (`text-indent`). The same holds on the line that
    has the cursor: the raw mark shows there, but the text does not move.
    Further lines of an item keep the indent of its text. Because the sizes are
    em, they follow the content zoom (section 11.3). A number wider than the
    box (`100.`) pushes its text a little to the right. The harness check
    `listIndentCheck` measures all this at 80, 100, and 150 %.
  - Block quotes have a left bar. Callouts `> [!type] Title` (note,
    abstract, info, todo, tip, success, question, warning, failure, danger,
    bug, example, quote, and their aliases) render as colored boxes with an
    icon and title, and their `+`/`-` fold markers work.
  - Tables always render as an editable grid (section 12).
  - Fenced code gets syntax colors for common languages.
  - Horizontal rules render as rules.
  - Frontmatter renders as a "Properties" table until the cursor enters it.
  - Math `$x$` and `$$x$$` renders with KaTeX.
  - Wikilinks show the alias or the name.
- **Look.** The look is calm and readable, with the text font of the system
  (section 19.1 names it for each system) and Cascadia Code for code, and the
  colors come from CSS variables for light and dark.
- **No page look.** The text column sits directly on the editor background,
  so do not add a paper sheet, card, shadow, border, or a different
  background color behind the column.
- **Adjustable content width.** The text column is centered, and its default
  maximum width is 750 px. The user changes it in these ways:
  - Drag either edge of the column. An invisible handle (about 8 px wide) runs
    along each edge and on hover shows a resize cursor and a thin, faint
    vertical line. The handles sit 48 px outside the text column, in the side
    margin, so the line does not touch the text or the row handles of a table
    (section 12.1). A drag moves both edges by the same amount, which keeps the
    column centered, and the edge follows the pointer directly, with no
    animation and no other UI.
  - Double-click a handle to go back to 750 px.
  - Ctrl+Alt+Left and Ctrl+Alt+Right change the width in 50 px steps, while
    Ctrl+Alt+F toggles full width (the column fills the window, minus the
    56 px side margin of section 11.4).
  - The limits are 400 px minimum and full width maximum.
  - One width applies to all tabs, and the Shell stores it in settings.
  - The text re-wraps live, and each shown view keeps the words at its top
    in place: `width.ts` takes the character at the top left of the text and
    its height on screen from the layout before the change, and scrolls it
    back to that height with `scrollIntoView`, so a long paragraph that
    re-wraps does not slide under the reader. A view whose top is a table, an
    image or another drawn block keeps its top block instead, as does a hidden
    tab. During a drag only the shown tabs take the new width at each step,
    so one step costs a few milliseconds whatever the number of open tabs,
    and the hidden tabs take it once when the drag ends. A table without set
    column widths re-fits at every step, while a table with column widths set
    by hand keeps them. `widthSmoothCheck` checks the place to the pixel and
    the cost of a step.
- **Line numbers** (`web/src/linenumbers.ts`). Settings, Editor turns them on
  (`lineNumbers`, section 11.6), and the default is off.
  - The markdown and the plain text views show the number of each source line
    in a gutter left of the text column, while the table view keeps its own
    row numbers and shows no gutter.
  - A wrapped line shows one number, on its first row, and a block that the
    preview draws in place of its source lines (a table, math, frontmatter)
    shows the number of its first line.
  - The gutter takes no room, because it sits in the left margin with its right
    edge 20 px left of the column, clear of the row handles of a table (section
    12.1), so the column and the width handles do not move when the numbers
    show. At full width the 56 px margin (section 11.4) holds four digits.
  - The look is quiet in every theme, with no background and no border, the
    muted text color at 60 % opacity, and a 0.75 em code font with the line
    height of the text.
- **Word count** (`web/src/count.ts`, `web/src/countbar.ts`). Settings,
  Editor turns on a slim bar at the bottom of the tab (`wordCount`, section
  11.6), and the default is off. Its text starts at the left edge of the text
  column, under the text, with and without line numbers.
  - The bar shows "1,234 words, 7,890 characters", and with a selection it
    shows "120 of 1,234 words, 640 of 7,890 characters", where more than one
    range adds up. The numbers use the separators of the UI language (section
    20.2).
  - The markdown view counts the text that the reader sees, so marks, link
    addresses, images, math, frontmatter, comments, HTML tags, the info string
    of a fence, and the type of a callout do not count, while the link text,
    the code, and the cell text do. The plain text view counts all of the
    text. The table view counts its cells, not the separators, and shows no
    selection count.
  - A word is a run of characters between spaces that has a letter or a
    digit, and each Chinese or Japanese character is one word. Characters
    include spaces, but a run of spaces counts as one, and spaces at the line
    ends and line breaks do not count. The tooltip also gives the number
    without spaces.
  - For speed, the bar counts 250 ms after the last change (60 ms after a
    selection change), in idle time, in parts of about 64 KB that end at a
    line break. A new change drops the count that runs, so typing never waits
    for a count. The harness check `viewOptionsCheck` types in a 3.4 MB file.
  - The actions `toggleLineNumbers` and `toggleWordCount` (section 13.1, no
    default chord) change the setting through `updateSettings`.

### 5.1 A safe subset of HTML

The markdown view renders a small, safe subset of HTML, while other HTML stays
its source text (`web/src/md/safehtml.ts`).

- **Where.** The subset applies to an HTML block, or to a paragraph that holds
  only HTML tags (a one-line `<picture>` and README badge lines are paragraphs
  to the parser). A line that starts with a block tag such as `<h2>` or `<p>`
  is an HTML block up to the next empty line. Like tables and math blocks, it
  renders while the cursor is outside it and shows its source while the cursor
  is in it.
- **Allowlist.** The formatting elements are `p`, `br`, `h1` to `h6`,
  `strong`, `b`, `em`, `i`, `u`, `s`, `del`, `code`, `pre`, `ul`, `ol`, `li`,
  `blockquote`, `hr`, `sub`, `sup`, `kbd`, `span`, `a` and `mark` (the
  `==highlight==` of markdown in a mixed cell or paragraph), and the image
  elements are `img`, `picture` and `source`. The kept attributes are `href`
  on `a`, then `src`, `alt`, `width` and `height` (whole numbers only) on
  `img`, `srcset` (its first URL) and `media` on `source`, and `align` on
  `p`, only as `center`. Every other attribute (`style`, `class`, `id`,
  `target`, `on*`) is dropped. A block with any other element (`div`,
  `table`, `script`, `style`, `iframe`, `form`, an unknown tag) or with
  nothing to show stays its source text.
- **HTML inside markdown.** A drawn table cell or a markdown paragraph that
  holds HTML tags other than `<br>` is read as a whole: its markdown becomes
  HTML (`markdownToHtml` with `rawTags`), its tags stay, and the same
  allowlist reads the result (`parseMixedHtml`). Anything outside the
  allowlist keeps the cell or paragraph as its source. A paragraph renders as
  a block while the cursor is not in it. In a cell, headings take the
  editor's heading look scaled to the cell (1.3, 1.2, 1.12, 1.06, 1 and 1 em),
  with tight paragraph spacing, and are no document headings. In such a cell
  or paragraph, wikilinks and markdown images show as their text.
- **Source views.** The cell editor is the source of its cell, so it renders
  no HTML, `<br>` included, also when it opened from the table menu without
  the focus. "Edit as markdown" shows the table source, with tags as text.
- **No parsed node reaches the page.** The block is parsed in an inert
  `<template>`, where nothing runs or loads, and the editor reads a small
  model from it and builds fresh elements. So no `on*` handler, `style`,
  `class`, `id` or other attribute of the source ever applies.
- **URLs.** Images use the same function as markdown images (`imageUrl`,
  section 4 and 18.3.6), so a relative path is a local file and web images
  follow the same rules. A scheme other than `http`, `https`, `file` and
  `data:image/` is dropped, and the image then shows its alt text. A link
  keeps `http`, `https`, `mailto`, a relative file or an anchor, and opens as
  a markdown link does (through the Shell, never in the app's page), while
  another scheme leaves its text without a link. There is no new network
  path.
- **Word count, spell check, copy.** Word count and spell check read the text
  of a block, not its tags or entities (a block with a script is skipped).
  Copy as rich text writes the same elements, with web links as links and
  images as their alt text.
- **Render HTML.** The setting `renderHtml` (section 11.6, default on) and the
  checkmark "Render HTML" in the tab menu of a markdown tab control it. A tab
  follows the setting until its switch is used, after which it keeps its own
  choice in its view state, also over a restart, and a change of the setting
  leaves it alone. When it is off, HTML blocks, HTML images and `<br>` show
  their source, while the markdown stays formatted.
- **`<picture>`** chooses by the theme of the app, not of the system, and
  only `(prefers-color-scheme: dark)` and `(prefers-color-scheme: light)`
  count. The `img` is the other theme. Both images are in the page and the
  theme shows one, so a theme switch needs no new render.
- **`<br>` in text** (for values on their own lines in a table cell). `<br>`,
  `<br/>` and `<br />`, with any attributes ignored, are a line break in a
  paragraph while the cursor is not on that line, and in a drawn table cell,
  while the cell editor shows the source. Alt+Enter in a cell (Option+Enter on
  macOS) inserts `<br>`, so the cell stays one markdown row. An escaped
  `\<br>`, a code span and every other tag stay text. Copy as rich text writes
  a real line break, while plain copy and the file keep the source, and word
  count and spell check skip the tag. A CSV field is plain text and gets no
  `<br>`, so Alt+Enter puts a real line break into it (section 12.1).
- **Not in the subset:** `<details>`, `<summary>` and tables.
- **Checks.** The Vitest files are `test/safehtml.test.ts` (the allowlist, the
  URL rules, fresh elements, copy), `test/mixedhtml.test.ts` (cells and
  paragraphs) and `test/br.test.ts`. The harness checks are `safeHtmlCheck`,
  `htmlFormatCheck`, `tableHtmlCheck` and `brCheck` (on*, style,
  `javascript:`, a script, an unknown tag, the source views, the switches),
  and `shell-tauri/tests/html_page.py` and `br_page.py` run in the real app.

### 5.2 Formatting

The format actions (`web/src/format.ts`) work only in the markdown view and
do nothing in the plain text and the table views.

- The inline actions are bold `**`, italic `*`, strikethrough `~~`,
  highlight `==`, inline code `` ` ``, and link, and the block actions are
  heading 1 to 6, normal text, bullet list, numbered list, task list, and
  quote. The chords are in section 13.1.
- An action works on the selection, or without a selection on the word at
  the cursor, and when there is no word there, it inserts the marks and puts
  the cursor between them.
- The toggle rule is the same for every format: when all of the selection
  already has the format, the action removes it, and otherwise the whole
  selection gets the format, also a mixed selection (part bold, part plain).
  A block action applies to every line that the selection touches. A heading
  or list action replaces the other heading or list format of the line (a
  list item becomes a heading) and keeps the indent of a nested item. Quote
  adds or removes one quote level, while Normal text removes all of them.
- Each action is one undo step (`userEvent` `input.format`).
- **Format toolbar** (`web/src/ui/formatbar.ts`). A small bar shows above a
  selection in a markdown view, or below it when there is no room above in the
  editor area. It shows while the text has the focus but not while the mouse
  button is down, and its buttons keep the selection. Settings, Editor turns it
  off (`formatToolbar`, section 11.6). The bar reads the layout only in the
  measure phase of CodeMirror, never during an editor update.
- The bar has two groups with a thin divider. The inline group has bold,
  italic, strikethrough, highlight, inline code, link, and Clear
  formatting, while the block group has the text style menu (Normal text,
  Heading 1 to 6) and bullet list, numbered list, task list, and quote.
- The bar follows one visual system: every button is 28 x 28 px with a
  16 px icon from one set (stroke 2), Link included. There is one hover
  state, one pressed state, and an "on" state (`aria-pressed`, the accent
  color) when all of the selection already has the format. Since that is
  the same test as the toggle rule, a press on an "on" button removes the
  format. The text style button shows the heading level of the selection.
- Clear formatting removes every inline format (bold, italic,
  strikethrough, highlight, inline code) that touches the selection, or the
  word at the cursor, as one undo step, but links stay.
- Each tooltip names the action and its chord ("Bold, Ctrl+B", in German
  "Fett, Strg+B").
- On a narrow window, the last buttons (the block group first) move into a
  "More" menu until the bar fits, and the menu lists them with their chords
  and their "on" state.
- For keys, Alt+F10 moves the focus to the first button, Left and Right
  (round), Home, and End move between the buttons, and Enter or Space runs
  one. Down opens the text style menu, and Esc gives the focus back to the
  text. The bar has one tab stop.
- **Link popup** (`web/src/ui/linkpopup.ts`). Ctrl+K, the toolbar, or the
  Format menu (section 19.6) opens it next to the selection, inside the window.
  On a new link it has the fields Text and URL, with the focus on URL, and on
  an existing link it shows the address with Open, Edit, and Remove. Open uses
  the link rules of section 11.7 (relative links and anchors work as in a
  click), and Remove keeps the text. Enter applies and Esc cancels, both giving
  the focus back to the text. Tab stays in the popup, and a click outside
  closes it.

## 6. Messages between Shell and Editor

The transport is the bridge of `web/src/bridge.ts`, which carries the Tauri IPC
in both directions (section 18.4). Each message is one JSON object with a
`type` field, `docId` is a string that the Shell gives each tab, and all text
uses LF line endings.

`web/src/protocol.ts` types every message in both directions and checks each
message from the Shell before the page acts on it. A message of an unknown type,
or one without a field that its handler needs, is dropped, and an optional field
of the wrong type is left out. The window UI messages (section 19.4) pass on
with all their fields, because the page reads each of them into its store with
its own parser. A Vitest test runs these parsers on one real message of each
type, recorded from the app with its values masked
(`shell-tauri/tests/golden/page_messages.json`), so a change on either side of
the wire fails a test.

### 6.1 Shell to Editor

| type | fields | effect |
|------|--------|--------|
| `open` | `docId`, `text`, `path` (string or null), `dir` (folder or null), `version` (with `writeAcks`, 0 for a new tab) | Make an editor view but do not show it yet. For an open tab, merge the text as an `external`. |
| `show` | `docId` | Show this view, hide the others, and focus it. |
| `close` | `docId` | Destroy the view. |
| `external` | `docId`, `text`, `version`, `ackSeq` (number or null) | The disk changed, so merge (section 3.3). |
| `written` | `docId`, `seq` | The text of that `changed` is on the disk (section 3.2). The Shell sends it only with `writeAcks`. |
| `writeFailed` | `docId`, `seq`, `error` | The write of that `changed` failed, so the tab stays dirty and the Editor tries again (section 3.2). |
| `saved` | `docId`, `path`, `dir` | The path changed after Save As. |
| `theme` | `mode` (`light` or `dark`) | Switch the colors. |
| `layout` | `contentWidth` (number in px, or null for full width) | Set the text column width for all views. The Shell sends it after `ready` and when an agent changes it. |
| `request` | `reqId`, `op`, `docId`, `args` | An agent operation (section 6.3), which the Editor answers with `response`. |

### 6.2 Editor to Shell

| type | fields | meaning |
|------|--------|---------|
| `ready` | none | The Editor has loaded, and the Shell sends its queued messages after this. |
| `changed` | `docId`, `text`, `seq`, `version` (both only with `writeAcks`) | Save this text (autosave or Ctrl+S). |
| `dirty` | `docId`, `dirty` (bool) | The text differs from what is on disk, which drives the tab dot. |
| `openLink` | `docId`, `kind` (`wiki`, `file`, `url`), `target` | The user clicked a link. |
| `shortcut` | `key` (example: `ctrl+w`, `ctrl+shift+tab`) | A key for the Shell. |
| `contentWidth` | `width` (number in px, or null for full width) | The user changed the column width (drag, double-click, or Ctrl+Alt keys), and the Shell stores it. The Editor sends it once at the end of a drag, not during it. |
| `response` | `reqId`, `result` or `error` | The reply to `request`. |

### 6.3 Editor operations (`request.op`)

In positions for agents, `line` is 1-based and `column` is 1-based.

| op | args | result |
|----|------|--------|
| `read` | none | `{ text, selection: { anchor:{line,column}, head:{line,column} }, dirty }` |
| `replace` | `oldText`, `newText`, `replaceAll` (bool) | `{ replacements }`. It is an error if `oldText` is not found, or if it is found more than once while `replaceAll` is false. |
| `insert` | `text`, `at`: `{line,column}` or `"start"`, `"end"`, `"cursor"` | `{ ok: true }` |
| `setText` | `text` | `{ ok: true }`, applied as a minimal diff. |
| `getSelection` | none | `{ anchor, head, text }` |
| `setSelection` | `anchor`, `head` (optional) | `{ ok: true }`, and the selection scrolls into view. |
| `scrollTo` | `line` or `heading` (text) | `{ line }` |
| `outline` | none | `{ headings: [ { level, text, line } ] }` |
| `flush` | none | `{ ok: true }`. It sends a pending autosave `changed` at once, and the Shell calls it before it closes a tab or the window. |

Agent edits flash like disk changes, and autosave then writes them.

The Editor also sends `changed` for an untitled document, with the same delay,
and the Shell keeps that text in its state folder (section 3.2) while the
document stays dirty until Save As. On Ctrl+S the Editor sends `changed` at
once (if the document has a path) and then `shortcut` `ctrl+s`, which the Shell
uses only to show Save As for untitled tabs, getting the text with `read`.

## 7. Control channel (Shell and zblock)

- On Windows the channel is a named pipe, `Zettelblock.Control.<user name>`,
  and on macOS and Linux it is a Unix domain socket in the folder of the user
  (section 18). It allows only the current user.
- **Development instance.** When the environment variable
  `ZETTELBLOCK_INSTANCE` is set (for example `dev`), the channel name gets
  `.<instance>` at the end (`Zettelblock.Control.<user>.dev`), settings go to a
  folder of their own (`%APPDATA%\Zettelblock-<instance>\` on Windows), and the
  webview data goes to `instances\<instance>` inside the app's local data
  folder (`%LOCALAPPDATA%\app.zettelblock\` on Windows). The app writes its log
  to stderr, not to a file. Because `zblock` reads the same variable and so
  talks to the same instance, a test build runs next to the installed app
  without touching its control channel or its settings.
- The format is one JSON object per line in UTF-8, and a client can send many
  requests on one connection, one at a time.
- Request: `{"id":1,"method":"open","params":{...}}`
- Reply: `{"id":1,"result":{...}}` or `{"id":1,"error":{"message":"..."}}`.
  An error that an agent permission causes also has `"code":"permissionDenied"`
  and `"action"` (section 8.2).

`tabId` is the same string as `docId`, and when a method takes an optional
`tabId`, the active tab is the default.

| method | params | result |
|--------|--------|--------|
| `ping` | none | `{ version, pid, contentWidth, shell }` (`shell` is `"tauri"`) |
| `open` | `paths` (absolute), `create` (bool, default false), `focus` (bool, default true) | `{ tabs: [TabInfo] }`. A file that is already open gets focus, not a second tab. |
| `new` | `path` (absolute, optional) | `{ tab: TabInfo }`. See section 14.4. |
| `listTabs` | none | `{ tabs: [TabInfo], activeTabId }` |
| `focusTab` | `tabId` | `{ ok }` |
| `closeTab` | `tabId` | `{ ok }`. It saves first. |
| `save` | `tabId` (optional), `path` (absolute, optional: Save As) | `{ ok, path }` |
| `editor` | `tabId`, `op`, `args` | The result of the Editor operation (section 6.3). |
| `setTheme` | `mode` (`system`, `light`, `dark`), `name` (theme), or both | `{ mode, name }` |
| `window` | `action` (`show`, `activate`, `minimize`, `maximize`, `restore`) | `{ ok }` |
| `setContentWidth` | `width` (px, or null for full width) | `{ width }` |
| `getSettings` | none | The settings (section 11.6). |
| `updateSettings` | any subset of the settings (section 11.6) | The settings (section 11.6). |
| `rename` | `tabId`, `name` (a file name, not a path) | `{ tab: TabInfo }`. See section 14.2. |
| `setViewMode` | `tabId` (optional), `mode` (`markdown`, `plain`, `table`) | `{ tab: TabInfo }`. See section 17.7. |
| `resolveTab` | `tabId` or `path` (absolute), or none for the active tab | `{ tabId }`, or `{ tabId: null }` when no tab matches. zblock uses it before a command on one tab, and it has no agent permission switch because it shows no list of tabs (section 8.2). |
| `debug` | `action` and its fields | Only in a debug build that runs a named instance (`ZETTELBLOCK_INSTANCE`). The test hooks send a message as if the Editor sent it (`postFromEditor`), run a script in the page (`eval`), read the messages that the Shell sent to the Editor (`posted`), read the state of the snap overlay (`snapOverlay`) and of the updater (`updates`), play a file drag or drop (`fileDrag`, `fileDrop`), check the menu bar (`menuCheck`), and run a window action (`runAction`). The release build has no `debug` method. |

`TabInfo` is `{ tabId, path, title, dirty, active, deletedOnDisk, mode,
tooLarge }` (section 17 covers `mode` and `tooLarge`), and `open` also takes an
optional `mode`.

## 8. CLI (`zblock`)

- `zblock` controls the running app with these commands: `open <files...>
  [--create] [--no-focus] [--mode markdown|plain|table]
  [--right|--left|--above|--below|--with <tab>]`, `new [file]`, `tabs`,
  `panes`, `read [tab]`, `save [tab]`, `close <tab>`, `focus <tab>`, `rename
  <tab> <name>`, `mode [tab] <markdown|plain|table>`, `outline [tab]`,
  `selection [tab]`, `select [tab] <line[:col]> [<line[:col]>]`, `scroll [tab]
  --line <n> | --heading <text>`, `replace [tab] --old <file> --new <file>
  [--all]`, `insert [tab] [--at start|end|cursor|<line[:col]>] [--file
  <file>]`, `set-text [tab] [--file <file>]`, `theme [system|light|dark]
  [blatt|papier|moos|tinte]`, `width`, `zoom <percent>`, `window`, `settings`,
  `set <key> <value>`, `set --file <file>`, `connect`, `mcp`, and `help`. A tab
  is a tab id or a path, and the output is JSON when `--json` is set, else
  short text.
- **Parity with the MCP tools.** Each MCP tool has a command with the same
  control channel call and the same checks. The text of `replace`, `insert`,
  `set-text`, and `set --file` comes from a file or from stdin (`-`), never
  from an argument, so multi-line markdown with quotes, backticks, and
  backslashes stays exact on every shell. The CLI reads UTF-8, drops a BOM, and
  turns CRLF and CR into LF. `set <key> <value>` changes one setting: a dotted
  key goes one level down (`colors.links`, `keymap.save`, `spellcheck.enabled`,
  `newSheet.location`), and `on`, `off`, `null`, and numbers keep their type.
- **Start the app when needed.** If the control channel does not answer,
  `zblock` starts the app (`Zettelblock.exe` on Windows) from its own folder
  and waits up to 10 s for the channel.
- **MCP, optional.** `zblock mcp` is an MCP server over stdio for apps without
  a terminal, and nothing registers it: Settings shows its JSON block only
  under "Other apps (MCP)" (section 19.5). Its 22 tools map to control methods:
  `open_files`, `new_tab`, `list_tabs`, `list_panes`, `focus_tab`, `close_tab`,
  `save`, `read_document`, `replace_text`, `insert_text`, `set_text`,
  `get_selection`, `set_selection`, `scroll_to`, `get_outline`, `set_theme`,
  `window`, `set_content_width`, `get_settings`, `update_settings`,
  `rename_file`, `set_view_mode`. Each tool starts the app if needed.

### 8.1 Coding agents and the skill

- Coding agents (Claude Code, Codex, OpenCode) use `zblock`, and the
  Zettelblock skill teaches them the commands and the rules:
  `agents/skills/zettelblock/SKILL.md` (Agent Skills format: `name` and
  `description` in the frontmatter, then the text). This file is the one
  source, and the Rust build takes it in (`include_str!` in `zettelblock-core`).
- `zblock connect --claude|--codex|--opencode|--all [--remove]` writes the
  skill into the user skill folder of each agent and changes nothing else:
  Claude Code `~/.claude/skills/zettelblock/SKILL.md`, Codex
  `~/.agents/skills/zettelblock/SKILL.md`, OpenCode
  `~/.config/opencode/skills/zettelblock/SKILL.md`. Each agent gets its own
  copy, so each one has Connect and Remove. OpenCode also reads the first two
  folders, so with Claude Code or Codex connected too it sees the skill twice
  with the same text. The OpenCode docs ask for unique names without saying
  which copy wins, but the copies are equal. `--all` takes the agents that are
  on the computer (on the PATH, or their home folder exists). Without an option
  the command shows the state, and `--print` prints the skill.
- Each written file ends with a marker comment, and update and removal touch
  only files with the marker, so a file of the user stays.
- At each start the app rewrites the installed copies with the marker that
  differ from its version, so an app update updates the skill, but it adds no
  copy.
- Settings, Agents (section 19.5) shows each agent with Connect, Update, or
  Remove, together with an AGENTS.md block to copy, the skill to copy, and the
  MCP JSON under "Other apps (MCP)". The web layer calls `agentsInfo` and
  `agentConnect` (section 19.4).
- No network: `zblock`, `zblock connect`, and `zblock mcp` make no internet
  connection, and the skill comes from inside `zblock`.

### 8.2 Agent permissions

- **Actions.** There are 24 agent actions in five groups. The key is the
  settings key, and the zblock command is in brackets where it differs:
  - Read: `tabs`, `read`, `outline`, `selection`, `settings`.
  - Edit: `replace`, `insert`, `setText` (`set-text`).
  - Navigate: `open`, `focus`, `scroll`, `select`, `arrange` (`open --right`,
    "Arrange panes").
  - Files: `save`, `close`, `rename`, `new`.
  - App: `set`, `keymap` (`set keymap`, "Change keyboard shortcuts"),
    `theme`, `width`, `zoom`, `mode`, `window`.

  The table is in `shell-tauri/crates/zettelblock-core/src/permissions.rs`, in
  `web/src/ui/settings/model.ts`, and in the test library `tests/client/`, and
  Vitest compares the three (`web/test/contracts.test.ts`).
- **Mapping.** Each control method maps to its action: `listTabs` to `tabs`,
  `getSettings` to `settings`, `open` (and an `open` with `place`, which puts
  the file into a pane, needs both `arrange` and `open`), `focusTab` to
  `focus`, `save`, `closeTab` to `close`, `rename`, `new`, `setTheme` to
  `theme`, `setContentWidth` to `width`, `setViewMode` to `mode`, and `window`.
  The `editor` ops map to `read`, `outline`, `selection` (`getSelection`),
  `replace`, `insert`, `setText`, `scroll` (`scrollTo`), and `select`
  (`setSelection`), while `updateSettings` needs one action for each kind of
  key: `zoom`, `theme` (`mode`, `name`), `width` (`contentWidth`), `keymap`
  (`keymap`), and `set` (all other keys). `ping`, the `flush` op, and
  `resolveTab` have no switch.
- **Default.** All actions are on except `keymap`. A missing key in
  `settings.json` takes its default, so an old settings file keeps every action
  except keyboard shortcuts, and the Settings row says "Off by default".
- **Where the check is.** The Shell checks the switches at the control channel
  before the method runs, so the check covers zblock and the MCP server alike.
  A name that is no method or no editor operation is refused before the
  switches are read (section 18.3.5 gives the error text). The
  Settings popup of the page reaches the same methods without this check,
  because the user is the one who uses it.
- **The second start is the user.** When the app starts with files while it
  already runs, it forwards them with `open` and `window activate`. The Shell
  exempts a client whose process is its own executable (section 18.3.5 names the
  check of each system), but only for `open` and `window`, and a request
  cannot claim this exemption.
- **The error.** A call that a switch turns off fails with `{"message", "code":
  "permissionDenied", "action"}`, and the message is `'<command>' is turned off
  in Zettelblock Settings, Agent permissions. Ask the user to turn it on.`
  zblock prints it after `zblock: ` on stderr and exits with code 3 (other
  errors: 1), while the MCP tool returns the same text as an error result. The
  skill (section 8.1) and the MCP instructions tell the agent not to retry, not
  to work around it (for example by writing the file on disk), and to tell the
  user.
- **Only the user changes the switches.** The Settings popup calls
  `setAgentPermissions` (a page-only `shellCall`, section 19.4), and no control
  method changes them: `updateSettings` refuses the key `agentPermissions` from
  an agent and from the page, and so does `zblock set agentPermissions.<key>`.
  `getSettings` shows them read-only, so an agent can see what is off, and
  `zblock settings` lists the commands that are off.
- **Keyboard shortcuts.** The switch `keymap` covers every shortcut, the keys
  of Undo agent change (section 3.5) included. With the switch on, an agent may
  change any shortcut, and the MCP schema of `update_settings` lists all 40 key
  actions.
- **Agents can tell the user.** The refusals are plain text that the agent can
  pass on:
  - The switches: "Only the user can change what agents may do. Ask the user
    to open Zettelblock Settings, Agent permissions."
  - The update setting: "Only the user can change how Zettelblock updates.
    Ask the user to open Zettelblock Settings, Updates." The Shell refuses
    `updateMode` from an agent with this text (section 19.4).
  - Keyboard shortcuts while `keymap` is off: "Only the user can change
    keyboard shortcuts while the Agent permission for them is off. Ask the
    user to change them in Zettelblock Settings, Shortcuts, or to turn on the
    permission in Settings, Agent permissions." It comes as a
    `permissionDenied` error, so zblock exits with 3.
  - The highlight of agent changes turned off (`flashSeconds` 0): "Only
    the user can turn off the highlight of agent changes. Ask the user to
    open Zettelblock Settings, Appearance, Advanced." In this way an agent
    with "Change settings" cannot hide the highlight of its own edits: it can
    set 1 to 5 seconds, and the Shell refuses only the value 0. The Settings
    popup can still choose Off, and `colors.flash` stays under "Change
    settings".

  The skill (rule 8) and the description of the MCP tool `update_settings` say
  so too.
- **Limits.** The switches cover what agents do through Zettelblock, and three
  limits are known and accepted:
  - An agent with other tools can still change files on disk. The intro of the
    Settings section says so, and also that Undo agent change and the History
    (section 3.5) can take back such changes while the file is open in a tab. A
    change while Zettelblock is closed, or to a file that is not open, is not
    in the History, and a tab that opens at the next start begins with an empty
    History.
  - An agent can start the app with a file, or open the file through the
    system, as the user does, and that opens the file even when `open` is off,
    because the Shell cannot tell such a start from a double-click by the user.
  - `resolveTab` answers while `tabs` is off. It gives only the opaque id of
    the active tab, or tells whether a path that the agent names is open, but
    it gives no paths and no titles, and reading the tab still needs `read`.
    A switch on it would block every command on one tab.

## 9. Install

The installers of the Tauri app install Zettelblock on each system (section
18.7): the app, `zblock` on the PATH, the "Open with" entries, and on Windows
the right-click verb "Open in Zettelblock". They register nothing with coding
agents, because `zblock connect` or Settings, Agents does that (section 8.1).

## 10. Tests

- Editor: Vitest covers the merge and diff logic, the table model, spell check
  prose extraction, and the contract tests of the shared tables (section 4). A
  test page (`web/harness.html`) with a fake Shell serves visual checks in a
  browser, and it also lists every design decision with a "Show" button, has a
  fake spell checker with two languages, and shows a gallery of all themes and
  modes.
- Shell and CLI: `cargo test` in `shell-tauri/` runs the unit tests (section
  18), and the end-to-end scripts in `tests/` (`shell.cs`, run with `dotnet
  run`, and `e2e.py`, both against `shell-tauri/target/debug`) are a test
  through the control channel, `zblock`, and `zblock mcp` on a dev instance,
  and an MCP script that opens files, writes to a file from outside, reads the
  editor state back, and checks that the cursor stayed in place.

## 11. Settings, themes, colors, zoom, spell check

### 11.1 What the user sees

The Settings popup has these choices in its sections Appearance, Editor, and
Spell check, and section 19.5 describes the popup and its layout. Every change
applies at once and persists.

1. **Mode:** a segmented control with System, Light, and Dark.
2. **Theme:** four theme tiles, each of which shows a small preview of its
   surface, text, and accent colors in the current mode.
   - `blatt` (default): neutral grays with a violet accent.
   - `papier`: warm paper tones (cream in light, warm charcoal in dark), a
     serif text font (Georgia, Cambria), and an amber-brown accent.
   - `moos`: cool neutral grays with a green accent.
   - `tinte`: slightly blue-tinted grays with an ink-blue accent and high
     contrast.
3. **Colors:** one row for each element: Links, Headings, Bold, Italic,
   Highlight, Inline code. Each row has a "Theme" choice (the theme decides)
   and named color swatches: violet, blue, teal, green, amber, orange, red,
   pink, gray. Because each named color has a tuned light value and dark
   value, one choice works in both modes. Links covers markdown links,
   wikilinks, and bare URLs, while Highlight sets the background of
   `==text==`. The Settings popup has the colors in the Advanced area of
   Appearance (section 19.5), together with the color of the highlight on agent
   changes (`flash`, section 3.5).
4. **Zoom:** a slider, the percentage, and a reset button. The range runs
   from 50 % to 200 % in 10 % steps, and the zoom scales only the document
   content (section 11.3).
5. **Spell check:** a switch, which is on by default (section 16).

### 11.2 Ownership

- **The Editor owns all color values.** Themes and named colors live only in
  the Editor CSS, and the Editor reports them to the Shell with the `palette`
  message, so the Shell never hard-codes theme colors.
- **The Shell owns the settings.** It stores them and sends them to the page
  (sections 11.3, 19.4), which draws Settings and the window UI (section 19) in
  the colors of the active theme and mode, while the Shell uses the palette for
  the parts that it draws itself (section 18).
- At start, the Shell uses the last palette that it stored in settings, so the
  window opens in the right colors before the Editor is ready.

### 11.3 Messages

Shell to Editor:

| type | fields | effect |
|------|--------|--------|
| `theme` | `mode` (`light` or `dark`), `name` (theme name) | Sets the mode and the theme. |
| `settings` | `spellcheck` (bool), `colors` (object: `links`, `headings`, `bold`, `italic`, `highlight`, `code`, `flash`, each a named color or null for "Theme"), `flashSeconds` (0, 1, 2, 3, or 5, see section 3.5), `zoom` (0.5 to 2.0, the content zoom below) | Applies the editor settings, and the Shell sends it after `ready` and after each change. |

Editor to Shell:

| type | fields | meaning |
|------|--------|---------|
| `palette` | `themes`: list of `{ name, label, light: Chrome, dark: Chrome }`. `colors`: list of `{ name, label, light, dark }` (hex) | Sent once after `ready`, and the Shell uses it for the parts that it draws itself (section 11.2). |
| `zoom` | `step` (+1, -1, or 0 for reset) | Sent on Ctrl+wheel in the Editor, after which the Shell changes the zoom setting and sends it back in `settings`. |

`Chrome` is `{ surface, strip, stripHover, text, textMuted, border, accent }`,
each a `#rrggbb` string. `surface` is the editor background, which the
active tab joins, and `strip` is the tab strip background.

**Zoom of the content.** The zoom (Settings, Ctrl+Plus, Ctrl+Minus, Ctrl+0,
Ctrl+wheel, `zblock zoom`) scales only the document content: the text,
tables, the CSV grid, and images. The tab strip, the title bar, menus, the
edit bar, Find, Settings, dialogs, and the History list keep their size,
because the system scale sizes them. The rules are these:

- The Shell never zooms the webview, which stays at 100 %, and instead sends
  the setting in `settings` (field `zoom`). A Shell that sends
  `settingsChanged` gives the page the same value there.
- The page (`web/src/zoom.ts`) sets the CSS variable `--zb-zoom` on the
  root. Because CodeMirror does not support CSS `zoom` or a transform on the
  content well, the content sizes use the variable in `calc()`: the text
  size (`--font-size`, and all `em` sizes that follow it), the column width,
  the fixed column widths and row heights of tables, and images (a set
  width, or the natural width).
- Content sizes stay in px at 100 %, which covers the column width
  (`contentWidth`) and the table sizes, and measures and drags divide by the
  zoom. This way a line keeps the same number of characters at every zoom,
  and the width handles stay 48 px outside the column edges.
- Each view keeps its top line through a zoom change.

The Editor forwards Ctrl+Plus (also Ctrl+=), Ctrl+Minus, Ctrl+0, and
Ctrl+Comma as `shortcut` keys `ctrl+plus`, `ctrl+minus`, `ctrl+0`,
`ctrl+comma`, while Ctrl+Alt+Left, Right, and F stay Editor keys for the
column width. (Ctrl+Alt+Plus and Ctrl+Alt+0 do not work on German and other
layouts, because Windows treats Ctrl+Alt as AltGr there.)

### 11.4 Layout margin

The text column always keeps at least 56 px between the window edge and the
text, on both sides, at every width and also at full width, and the drag
handles sit in this margin, 48 px outside the column edges (section 5).

### 11.5 Spell check

Section 16 describes the spell check: the setting, the checking, the
messages, and the context menu.

### 11.6 Control channel and MCP

- `setTheme` takes `mode`, `name`, or both, and it returns `{ mode, name }`.
- The control method `getSettings` returns `{ mode, name, colors, zoom,
  spellcheck, contentWidth, keymap, newSheet, showLogo, flashSeconds,
  formatToolbar, lineNumbers, wordCount, renderHtml, whatsNew, language }`.
  - `spellcheck`: `{ enabled, languages, words }` (section 16.1), where
    `languages` is the list in use, also when it comes from the Windows
    default.
  - `keymap`: action to chord, or null (section 13.3).
  - `newSheet`: `{ location, folder }` (section 14.1).
  - `colors`: a named color or null ("Theme") for each of `links`, `headings`,
    `bold`, `italic`, `highlight`, `code`, and `flash` (the highlight on
    outside and agent changes, section 3.5). `zblock set colors.flash teal`
    changes one key.
  - `showLogo`: whether to show the logo (the leaf) at the left of the title
    bar (bool, default true), and Settings names the row "Show the logo".
  - `formatToolbar`: whether to show the format toolbar near a selection
    (section 5) (bool, default true), and Settings, Editor names the row
    "Format toolbar".
  - `lineNumbers`: whether to show line numbers beside the text (section 5)
    (bool, default false), and Settings, Editor names the row "Line numbers".
  - `wordCount`: whether to show the word count bar at the bottom of the tab
    (section 5) (bool, default false), and Settings, Editor names the row "Word
    count". Agents change both with the "Change settings" permission (section
    8.2), for example `zblock set wordCount on`.
  - `renderHtml`: whether to show HTML in markdown rendered (bool, default
    true, and a value that is not a bool is true), and Settings names the row
    "Render HTML". A tab can override it with `renderHtml` in the tab's
    `viewState` (true or false, a missing value follows this setting), which
    the page keeps and the Shell stores with the session. Agents change the
    global one with "Change settings" (section 8.2), for example
    `zblock set renderHtml off`.
  - `whatsNew`: whether to show the What's new card on the first start after an
    update (section 19.5) (bool, default true), and Settings, Updates names the
    row "Show what's new after an update". Agents may change it with "Change
    settings" (section 8.2), but it never hides the line about a changed
    privacy policy.
  - `language`: the UI language (section 20.2), which is `system` (default),
    `en`, or `de`, and any other value is an error. Settings, Appearance names
    the row "Language".
  - `flashSeconds`: the duration of the highlight on outside and agent
    changes (section 3.5), which is 0 (off), 1, 2, 3, or 5, with a default
    of 2, and any other value is an error. The Shell also sends it to the
    Editor in the `settings` message. `zblock set flashSeconds 3` changes it,
    and `off` means 0. Agents change it with the "Change settings" permission
    (section 8.2), but they cannot set 0, because only the user turns the
    highlight off (section 8.2, the refusals).
- The control method `updateSettings` takes any subset of those fields, applies
  them, and returns the full settings. Because it checks all fields first, a
  single wrong field means that nothing changes and the reply is an error.
  `spellcheck` can also be a plain `true` or `false` (for `enabled`), and an
  unsupported language tag is an error that lists the supported tags.
- In settings.json the theme mode keeps the old key `theme`, and the theme
  name has the key `themeName`, so old settings files still load. An old
  `"spellcheck": true` or `false` also loads, as the value of `enabled`.
- MCP: `set_theme` takes an optional `name`, and the tools are
  `get_settings` and `update_settings`. CLI: `zblock settings [--json]` and
  `zblock zoom <percent>`.

### 11.7 Link safety

A link in a document must not make Windows connect to another computer, and a
link must not create a file outside the folder of the document.

- Reject UNC and device paths (`\server\...`, `\?\`, `\.\`) in links,
  unless an open document is already on the same share, and do this before
  any file system call.
- Create a missing wikilink target only inside the folder of the document,
  and reject rooted names and names with `..`.
- For local images, refuse a path when the file or a folder above it is a
  reparse point (symbolic link or junction) that leads to a network share.

# End-to-end tests for the app, zblock, and the MCP server

This folder holds the end-to-end tests: they start the app and talk to it through the control
channel, `zblock`, and `zblock mcp`. The C# test is a file-based app, which .NET 10 runs with
`dotnet run <file>.cs`.

## Every test in the repository

| Folder | What it tests | Run |
|--------|---------------|-----|
| `web/test/` | The editor, its parts and the message contracts, without a browser (Vitest) | `npx vitest run` in `web/` |
| `web/harness/` | The editor's test page in a headless browser, with a fake Shell | `npm run harness` in `web/` |
| `web/test/fixtures/` | The texts that the editor's tests read | read by the tests in `web/test/` |
| `shell-tauri/` | The Rust unit and contract tests of the Shell, `zblock` and the core | `cargo test --workspace` in `shell-tauri/` |
| `shell-tauri/tests/` | The app-level tests in Python: the live app, page and Shell, one script for each area | `python shell-tauri/tests/run_all.py` |
| `tests/` | The end-to-end tests of this folder: `shell.cs` and `e2e.py` | see below, or through `run_all.py` |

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

On Windows, every test that opens a window runs inside `shell-tauri/tests/foreground_check.py`.
The default group fails as a whole when an app under test owned the foreground window at any
moment. `tests/shell.cs` is skipped with a note when `dotnet` is not installed.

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
  without the keyboard focus and never takes it, and typing in another window
  cannot reach the test documents. `document.hasFocus()` is then false, and the
  app refuses a window change that would take the focus (show, maximize,
  restore, minimize). `shell.cs` then checks that refusal instead of the
  window change. Set `ZB_TEST_FOCUS=1` for a run with the window focused, which
  checks the real window changes: run it before a release, with nobody
  typing, together with `shell-tauri/tests/placement.py`.
- To prove that a run never takes the focus, start it through
  `python shell-tauri/tests/foreground_check.py dotnet run tests/shell.cs`
  (or `python tests/e2e.py`). It fails when the app under test owns the
  foreground window at any moment.
- `shell.cs` takes optional arguments: `-- <appDir> <cliDir> <workDir>`. The
  defaults are `shell-tauri/target/debug` for the app and `zblock`. The work
  folders go to `zettelblock-tests` in the temporary folder.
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
- `client/` is the control channel client for the C# tests (this folder and
  `shell-tauri/tests/`): the pipe names, the method names, and the agent
  permission table with its refusal texts. `web/test/contracts.test.ts` keeps it
  equal to the app.
