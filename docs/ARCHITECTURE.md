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

Sections 1 to 17 describe the app and its behaviour, section 18 the Shell on
each system with the installers and the release, section 19 the window UI
that the web layer draws, and section 20 the UI language.

1. [Goals](#1-goals)
2. [Parts](#2-parts)
3. [Document lifecycle](#3-document-lifecycle)
4. [Shell behaviour](#4-shell-behaviour)
5. [Editor (web)](#5-editor-web)
6. [Messages between Shell and Editor](#6-messages-between-shell-and-editor)
7. [Control channel (Shell and zblock)](#7-control-channel-shell-and-zblock)
8. [CLI (`zblock`)](#8-cli-zblock)
9. [Install](#9-install)
10. [Tests](#10-tests)
11. [Settings, themes, colours, zoom, spell
    check](#11-settings-themes-colours-zoom-spell-check)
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

- **The Shell owns the disk.** Only the Shell reads, writes, and watches files.
- **The Editor owns the text in memory.** Only the Editor changes document
  text, and agent edits that come through the control channel go into the
  Editor as CodeMirror transactions, so the cursor, the scroll position, and
  undo history stay correct.
- **The Editor merges.** The Editor knows the unsaved local text, so it does the
  three-way merge when the disk changes.
- **One webview for all tabs.** The Editor keeps one `EditorView` per tab in its
  own hidden `<div>`, and a tab switch shows a different `<div>`, so each tab
  keeps its own scroll position, selection and undo history.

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
- **Quit and shutdown ask nothing.** A quit stores the last text and exits,
  and the tabs come back. On Windows, a shutdown or a sign-out, and an
  installer that closes the app through the Restart Manager, end the app at
  once: the window toolkit exits on `WM_ENDSESSION`, without the steps of a
  quit. Everything the page has saved stays, so there, as after a crash, only
  text typed in the last moment (the autosave delay, 300 ms) can be lost.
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
- **The recovery bar.** When the Shell kept edits for a file that still
  exists, the `open` message of that file's tab carries them as `recovery`,
  with the text and the cause: the file changed on disk just before, the
  write failed, or the file was missing. The Shell always names a cause, and
  the page reads one it does not know as none, which has a general line of
  its own. The tab shows the file as it is, and a bar above it
  (`web/src/recovery.ts`) gives the line for the cause with three buttons.
  Show the difference opens a dialog with the diff from the file to the kept
  edits, under a key line that says which side is which. Its main answer,
  and the answer of Esc, is Close, which leaves the bar. The dialog also
  offers the bar's other two actions. Open in a new tab and Discard go to
  the Shell as `recoveryAction` (`web/src/ui/recovery.ts`), Discard only
  after a question whose main answer, and the answer of Esc, is Cancel. The
  Shell answers with `recoveryDone`, and the bar goes. Since the Shell
  offers the edits with every open until then, the bar comes back after a
  restart.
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
5. Changed ranges flash with a soft highlight that fades in 5 s (the setting
   `flashSeconds`, section 3.5), so the user sees what the agent changed.

A minimal diff (common prefix and suffix, or diff-match-patch for larger
changes) keeps CodeMirror's position mapping correct, and through the mapping
CodeMirror keeps the cursor in place and the scroll anchor on the visible
content. Never replace the whole document.

**A save or a close that finds a change first.** A save or a close writes only
when the disk holds the text that the Shell wrote or sent last. Otherwise the
Shell writes nothing, sends the disk text as an `external` before it answers,
and answers `{ ok: false, changedOnDisk: true }` (section 18 has the Shell's
side). The page merges that text as above, and the autosave then writes the
merged text, so a save needs no second try. When the user closed the tab, the
`external` carries `reason: "close"`, and the tab stays open while a dialog
(`web/src/ui/closecheck.ts`) shows what changed since the close. It names the
file, and above its diff it says how many disk changes were not applied, when
there are any. Keep open, the main answer and the answer of Esc, shows the
tab. Close anyway asks the Shell again, which then writes the merged text and
closes the tab. Several tabs closed at once get one dialog each, one at a
time, in the order of their changes. A change that comes while a dialog shows
appears in its diff. An agent's save or close gets an error instead and no
dialog, and at quit the Shell keeps the user's text as a recovery copy.

### 3.4 Delete and recreate

If the file disappears, the tab shows a "Deleted on disk" badge and keeps the
text, and autosave stops for that tab. If the file appears again, the Shell
treats it as a disk change (section 3.3) and clears the badge.

### 3.5 Undo agent change and the history

Zettelblock has an "Undo agent change" command apart from the user's Ctrl+Z,
and a short local history of the file before each agent edit. The code is in
the web layer: `web/src/outside.ts` (no DOM, with Vitest), `web/src/doc.ts`,
the edit bar in `web/src/editbar.ts`, and `web/src/ui/history.ts`.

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
  not. The text of an undone change flashes, and the view centres it only
  when its start is out of view (`web/src/reveal.ts`), so a user who sees
  the text keeps their place. The undo is a user edit for autosave, but it
  does not go into the Ctrl+Z history. A tab keeps the last 100 steps.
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
  - **Slide.** The bar slides in from above when it shows and back up when
    it goes, in 180 ms with a soft start and a calm end, and the text below
    eases with it instead of jumping (`slide` in `web/src/editbar.ts`). The
    Web Animations API moves the bar, the panels below it and the scroller
    with `transform`, so the page lays out at the start and the end of a
    slide and not in each of its frames. For the whole slide the bar keeps
    its row and the scroller reaches below its place by the bar's height,
    clipped by the editor, so no gap shows under the text, and the same
    layout serves both directions. The bar is clipped at the top of its row,
    so it never draws over a panel above it, such as the recovery bar, and
    the panels' strip is clipped at its moving bottom, so the text shows
    there. The animations are made in the same task as the change, so no
    frame shows the bar at full height first. They hold their first frame
    until the frame with the change has drawn and play from there, so the
    change's own work, such as the layout of a large table or the cell that
    opens again at the caret, does not land in the frames of the slide. A
    minimized or hidden window draws no frames, so a change that arrives
    then slides the bar in when the window shows again. A change during a
    slide carries on from where the text is at that moment. CodeMirror draws
    the caret, the selection and the highlight of the change inside the
    scroller, so they move with the text. At the end of a slide the format
    toolbar takes its place by the text again. While a drag in a table runs,
    a slide waits for the drag to end, since the drag's lifted row or column
    is placed in the window's coordinates. With `prefers-reduced-motion` the
    bar shows and goes at once.
  - **Narrow panes.** The bar keeps one row at every width, so a narrow pane
    (down to 170 px) pushes the text down no further than a
    wide one. The message takes only the room the buttons
    leave and ends with an ellipsis, and when even that is not enough, the
    buttons shrink with an ellipsis too while the close button keeps its
    size. Screen readers still get the full texts, and a hover shows them
    (`title`).
  - **Focus.** The bar draws its buttons again at each outside write and
    after each step, so it gives the focus back to the same button, or to
    the text when that button is gone. After a pointer click on "Undo agent
    change", the focus goes to the text at its caret, so the user can type
    on. After Enter or Space, the rule of the redraw applies. Close puts the
    focus in the text.
  - **Check.** `editBarSlideCheck` fails when a frame moves the text by more
    than half the bar, when the text does not end one bar height lower and
    come back when the bar closes, or when the scroll position or the caret
    moves. It also counts the size changes of the scroller while a slide
    plays.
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
  duration, which is 0 (off), 1, 2, 3, or 5 seconds with a default of 5, and
  the Advanced area of Settings, Appearance (section 19.5) has one row for it
  with these five choices. The same duration applies to every highlight: agent
  edits, disk changes, Undo agent change, Restore, and table cells. The Shell
  sends the value in the `settings` message, and `web/src/flash.ts` sets the
  CSS variable `--zb-flash-duration` for the fade and removes the highlight 100
  ms after the fade ends. With 0, no highlight shows. The colour is the key
  `flash` of the setting `colors` (section 11.6): "Theme" (null, the default)
  keeps the theme colour `--flash`, while a named colour sets `--flash` to its
  see-through variant (`--c-<name>-hl`, the same as the Highlight element).
  These variants have their own light and dark values, so the text stays
  readable in both modes, and the Advanced area has a second row for the colour.

## 4. Shell behaviour

This section covers what the Shell does on every system. Section 18 says how
the Tauri shell does it, and section 19 describes the window UI in the web
layer (the tab strip, the menus, the dialogs, and Settings).

**One contract.** The web tables in
`web/src/ui/settings/model.ts` are the contract (the permission rows, the
default-off set, the refusal texts, the settings keys, the colour keys, and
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
  own. There are a few exceptions: Undo agent change, Redo agent change,
  Restore and Use disk version centre the changed text when its start is out
  of view and leave the view as it is when it is in view, a growing file in
  plain mode follows its end while the user is at the end, and the edit bar
  slides the text down by its height when it shows and back up when it goes
  (section 3.5). Nothing else scrolls, whether it is a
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
  selected part of such text also gets a mark in the selection colour
  (`selectionOnBackground` in the same module), computed only for the visible
  part of the selection. `selectionOnBackgroundCheck` and `selcheck.mjs` check
  it. The browser's own (blue) selection never shows in a document. CodeMirror
  hides it only in text lines, so a rule in `styles.css` hides it in drawn
  blocks too (a table crossed by a main selection), and one in `table.css`
  hides it in the open cell, since CodeMirror gives a focused element inside
  the main text the browser's colour and the cell editor is such an element.
  Text fields keep their own. This is checked by `web/harness/selcheck.mjs`
  (real mouse and key input, blue pixels counted in screenshots).
- **Live preview.** Decorations come from the Lezer markdown syntax tree.
  Syntax marks hide when the selection does not touch the line (inline marks)
  or the block (tables, math blocks, frontmatter, code fences). Block widgets
  come from a `StateField`, because CodeMirror does not allow block replace
  decorations from a view plugin. An update parses for a short time only and
  the rest of the tree comes later, so after an edit in a large file the tree
  can end before a block. Past that point the field keeps the earlier block
  widgets, mapped through the edit, until the tree catches up. A kept table is
  made again from its current text, so an open cell stays open and every key
  reaches it.
  - Headings are sized in clear steps (h1 about 1.8em down to h6 1em), with
    the `#` hidden.
  - Bold, italic, strikethrough, inline code, and highlight `==x==` render as
    formatting.
  - Links show only the label, and a click opens them, as does Ctrl+click.
    Same-document links such as `#1-goals` match generated heading IDs.
    IDs use lowercase heading text and replace spaces with hyphens.
    They preserve hyphens and underscores, but remove formatting and other punctuation.
    Duplicate IDs receive numeric suffixes in document order.
    Local wikilinks and agent commands keep heading-text lookup.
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
    em, they follow the content zoom (section 11.3). In a numbered list whose
    widest number has two digits or more, the box is as wide as that many
    digits (`1ch` each, the digit width of the line's font) and 0.85 em for the
    dot and the space, and never less than 1.4 em. So the mark fits in any font,
    and every item's text in the list starts at the same place. The harness
    check `listIndentCheck` measures all this at 80, 100, and 150 %.
  - Block quotes have a left bar. Callouts `> [!type] Title` (note,
    abstract, info, todo, tip, success, question, warning, failure, danger,
    bug, example, quote, and their aliases) render as coloured boxes with an
    icon and title, and their `+`/`-` fold markers work.
  - Tables always render as an editable grid (section 12).
  - Fenced code gets syntax colours for common languages.
  - Horizontal rules render as rules.
  - Frontmatter renders as a "Properties" table until the cursor enters it.
  - Math `$x$` and `$$x$$` renders with KaTeX.
  - Wikilinks show the alias or the name.
- **Look.** The look is calm and readable, with the text font of the system
  (section 19.1 names it for each system) and Cascadia Code for code, and the
  colours come from CSS variables for light and dark.
- **No page look.** The text column sits directly on the editor background,
  so do not add a paper sheet, card, shadow, border, or a different
  background colour behind the column.
- **Adjustable content width.** The text column is centred, and its default
  maximum width is 750 px. The user changes it in these ways:
  - Drag either edge of the column. An invisible handle (about 8 px wide) runs
    along each edge and on hover shows a resize cursor and a thin, faint
    vertical line. The handles sit 48 px outside the text column, in the side
    margin, so the line does not touch the text or the row handles of a table
    (section 12.1). A drag moves both edges by the same amount, which keeps the
    column centred, and the edge follows the pointer directly, with no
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
    tab. During a drag, visible tabs update their width at each step.
    Hidden tabs update once when the drag ends. A table without set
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
    muted text colour at 60 % opacity, and a 0.75 em code font with the line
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
  colour) when all of the selection already has the format. Since that is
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
| `theme` | `mode` (`light` or `dark`), `name` (`blatt`, `papier`, `moos`, or `tinte`, section 11.1) | Switch the colours. |
| `layout` | `contentWidth` (number in px, or null for full width) | Set the text column width for all views. The Shell sends it after `ready` and when an agent changes it. |
| `request` | `reqId`, `op`, `docId`, `args` | An agent operation (section 6.3), which the Editor answers with `response`. |

The Shell also sends `settings` and `settingsChanged` (section 11.3),
`keymap` (section 13.3), `mode` (section 17.6), `spellResult`,
`spellSuggestResult` and `spellChanged` (section 16.3), `recoveryDone`
(section 3.2), and the messages of the window UI: `host`, `windowState`,
`tabState`, `updateState`, `command`, `dialog`, `fileDrag`, `captionHover`,
and `shellReply` (section 19.4).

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

The Editor also sends `zoom` (section 11.3), `viewState` (section 15),
`spell`, `spellSuggest`, `spellAdd` and `spellIgnore` (section 16.3), and the
messages of the window UI: `captionRect`, `dialogResult`, and `shellCall` with
its methods (section 19.4).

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
  An error that an agent can act on also has a stable `"code"` beside its
  message, one of the list in `zettelblock_core::error::CODES`:
  `permissionDenied` (with `"action"`, section 8.2), `unknownMethod`,
  `noSuchTab`, `fileNotFound`, `fileTooLarge`, `fileNotText`, `changedOnDisk`,
  `unsavedText`, `editorTimeout` and `tabRequired`. A code keeps its name, so a
  client acts on the code, not on the message, which is written for people.
  Any other error has no code, and its reply is the message alone.

`tabId` is the same string as `docId`, and when a method takes an optional
`tabId`, the active tab is the default.

| method | params | result |
|--------|--------|--------|
| `ping` | none | `{ version, pid, contentWidth, shell }` (`shell` is `"tauri"`) |
| `open` | `paths` (absolute), `create` (bool, default false), `focus` (bool, default false), `front` (bool, default false), `place` (optional: `{ side, tabId }` or `{ side, path }`, with `side` one of `right`, `left`, `above`, `below`, or `with`) | `{ tabs: [TabInfo] }`. A file that is already open keeps its tab, with no second tab. With `place`, the files open in a new pane on that side of the named open tab, or in its pane for `with` (the Panes paragraph of section 19.4). By default the files open in the background: the active pane, the active tab and the keyboard focus stay as they are, and the window stays where it is, so the user writes on. One case differs: when the window shows only an empty untitled tab and does not have the keyboard, the last file of an open with no `place` takes the place of that tab, so no file waits behind an empty sheet. With `focus`, the last file becomes the active tab and its pane the active pane, and the window stays where it is. `front` does the same and also brings the window to the front. |
| `new` | `path` (absolute, optional), `focus` and `front` (bool, default false, as for `open`) | `{ tab: TabInfo }`. See section 14.4. |
| `listTabs` | none | `{ tabs: [TabInfo], activeTabId, panes, collapsed }`. Each of `panes` is `{ position, active, showingTabId, tabIds }`, with `position` in words such as "right, top". `collapsed` is true while a narrow window draws only the active pane, and the panes still count as in the tree. Each tab also has `pane` (its pane's `position`) and `showing`. No pane ids (the Panes paragraph of section 19.4). |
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
| `debug` | `action` and its fields | Only in a debug build that runs a named instance (`ZETTELBLOCK_INSTANCE`). The test hooks send a message as if the Editor sent it (`postFromEditor`), run a script in the page (`eval`), read the messages that the Shell sent to the Editor (`posted`), read the state of the snap overlay (`snapOverlay`) and of the updater (`updates`), play a file drag or drop (`fileDrag`, `fileDrop`), check the menu bar (`menuCheck`), run a window action (`runAction`), and set native full-screen state (`setFullscreen`, with boolean `on`). The release build has no `debug` method. |

`TabInfo` is `{ tabId, path, title, dirty, active, deletedOnDisk, mode,
tooLarge }` (section 17 covers `mode` and `tooLarge`), and `listTabs` adds
`pane` and `showing`. `open` also takes an optional `mode`.

## 8. CLI (`zblock`)

- `zblock` controls the running app with these commands: `open <files...>
  [--create] [--focus] [--front] [--mode markdown|plain|table]
  [--right|--left|--above|--below|--with <tab>]`, `new [file] [--focus]
  [--front]`, `tabs`,
  `panes`, `read [tab]`, `save [tab]`, `close <tab>`, `focus <tab>`, `rename
  <tab> <name>`, `mode [tab] <markdown|plain|table>`, `outline [tab]`,
  `selection [tab]`, `select [tab] <line[:col]> [<line[:col]>]`, `scroll [tab]
  --line <n> | --heading <text>`, `replace [tab] --old <file> --new <file>
  [--all]`, `insert [tab] [--at start|end|cursor|<line[:col]>] [--file
  <file>]`, `set-text <tab> [--file <file>]`, `theme [system|light|dark]
  [blatt|papier|moos|tinte]`, `width`, `zoom <percent>`, `window`, `settings`,
  `set <key> <value>`, `set --file <file>`, `connect`, `mcp`, and `help`. A tab
  is a tab id or a path, and the output is JSON when `--json` is set, else
  short text. Without a tab, a command uses the focused tab, except
  `set-text` and the MCP tool `set_text`: a whole-text replace must name its
  tab, so without one it is refused with `tabRequired` and changes nothing.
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

## 11. Settings, themes, colours, zoom, spell check

### 11.1 What the user sees

The Settings popup has these choices in its sections Appearance, Editor, and
Spell check, and section 19.5 describes the popup and its layout. Every change
applies at once and persists.

1. **Mode:** a segmented control with System, Light, and Dark.
2. **Theme:** four theme tiles, each of which shows a small preview of its
   surface, text, and accent colours in the current mode.
   - `blatt` (default): neutral greys with a violet accent.
   - `papier`: warm paper tones (cream in light, warm charcoal in dark), a
     serif text font (Georgia, Cambria), and an amber-brown accent.
   - `moos`: cool neutral greys with a green accent.
   - `tinte`: slightly blue-tinted greys with an ink-blue accent and high
     contrast.
3. **Colours:** one row for each element: Links, Headings, Bold, Italic,
   Highlight, Inline code. Each row has a "Theme" choice (the theme decides)
   and named colour swatches: violet, blue, teal, green, amber, orange, red,
   pink, gray. Because each named colour has a tuned light value and dark
   value, one choice works in both modes. Links covers markdown links,
   wikilinks, and bare URLs, while Highlight sets the background of
   `==text==`. The Settings popup has the colours in the Advanced area of
   Appearance (section 19.5), together with the colour of the highlight on agent
   changes (`flash`, section 3.5).
4. **Zoom:** a slider, the percentage, and a reset button. The range runs
   from 50 % to 200 % in 10 % steps, and the zoom scales only the document
   content (section 11.3).
5. **Spell check:** a switch, which is on by default (section 16).

### 11.2 Ownership

- **The Editor owns all colour values.** Themes and named colours live only in
  the Editor CSS, and the Editor reports them to the Shell with the `palette`
  message, so the Shell never hard-codes theme colours.
- **The page background of each theme as data.**
  `web/src/theme-backgrounds.json` holds the `--bg` of each mode and theme,
  keyed as the page sets its attributes (`"light/blatt"`), so a program can
  know the colour before the page has drawn.
  `web/scripts/theme-backgrounds.mjs` writes it from `themes.css` with a
  browser engine that computes the cascade (`npm run themes`). `npm run build`
  runs it with `--check` and fails when the committed file differs from what it
  would write, and `web/test/theme-backgrounds.test.ts` fails when the file and
  the CSS or the page's list of themes differ.
- **The theme at load.** Until the Shell sends `theme`, the page keeps a mode
  and theme that `<html>` already carries when the page loads
  (`data-theme`, `data-theme-name`), so its first paint is in that theme. The
  Shell sets them this way (section 18.3.8). Without them it follows the
  system mode with `blatt` (`startTheme` in `web/src/settings.ts`).
- **The Shell owns the settings.** It stores them and sends them to the page
  (sections 11.3, 19.4), which draws Settings and the window UI (section 19) in
  the colours of the active theme and mode, while the Shell uses the palette for
  the parts that it draws itself (section 18).
- At start, the window and the page's first paint have the background of the
  theme that the page will draw, from `theme-backgrounds.json`, except for a
  theme that follows the system on macOS and Linux (section 18.3.8).

### 11.3 Messages

Shell to Editor:

| type | fields | effect |
|------|--------|--------|
| `theme` | `mode` (`light` or `dark`), `name` (theme name) | Sets the mode and the theme. |
| `settings` | `spellcheck` (bool), `colors` (object: `links`, `headings`, `bold`, `italic`, `highlight`, `code`, `flash`, each a named colour or null for "Theme"), `flashSeconds` (0, 1, 2, 3, or 5, see section 3.5), `zoom` (0.5 to 2.0, the content zoom below) | Applies the editor settings, and the Shell sends it after `ready` and after each change. |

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
  formatToolbar, lineNumbers, wordCount, renderHtml, whatsNew, language,
  systemTitleBar, updateMode, version, update, agentPermissions }`. This
  section describes the editor settings. `systemTitleBar` is in section
  18.3.8, `updateMode`, `version` and `update` in section 18.8, and
  `agentPermissions`, which agents can only read, in section 8.2.
  - `spellcheck`: `{ enabled, languages, words }` (section 16.1), where
    `languages` is the list in use, also when it comes from the Windows
    default.
  - `keymap`: action to chord, or null (section 13.3).
  - `newSheet`: `{ location, folder }` (section 14.1).
  - `colors`: a named colour or null ("Theme") for each of `links`, `headings`,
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
    of 5, and any other value is an error. A settings file keeps the value
    that it holds, so only a file without the key, or with a value outside
    the choices, gets the default. The Shell also sends it to the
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
  The check fails closed and never connects to a server itself:
  - It accepts only a drive path (`C:\...`) or a plain UNC path
    (`\\server\share\...`) and refuses device and NT namespace forms
    (`\\?\`, `\\.\`, `\??\`, `GLOBALROOT`, `\Device\`), also as link targets.
  - A mapped network drive counts as a share.
  - It walks the path from the root down and reads a part only after it has
    checked every part above it, so no link above a part can redirect the
    read. At a link, it checks the new path again from its root (16 links at
    most).
  - A part that it cannot read blocks the image, except on an allowed share.

## 12. Table editor

Tables never fall back to raw markdown while the user edits them: the user
edits them like a simple grid, while the file stays a plain GFM table.

### 12.1 Behaviour

- **Cells are editable in place.** A click in a cell puts the cursor there,
  and inline markdown in a cell renders like in the rest of the document
  (bold, links, code, math) and reveals its syntax at the cursor.
- **Keys in a cell:**
  - Tab and Shift+Tab move to the next and previous cell, and Tab in the last
    cell adds a row.
  - Enter moves to the cell below and adds a row when pressed in the last
    row. Enter in an empty last row removes that row and leaves the table,
    like leaving a list, while Shift+Enter moves to the cell above.
  - Alt+Enter (Option+Enter on macOS) inserts `<br>`, a line break inside the
    cell (section 5.1), so the cell stays one markdown row. In a CSV or TSV
    field it inserts a real line break, and the field gets quotes (section
    17.4).
  - Arrow keys move inside the cell text and go to the next cell at the text
    edge, while Up from the header row and Down from the last row leave the
    table into the document.
  - Esc closes the cell editor and selects the cell, and a second Esc leaves
    the table to the line below.
  - Ctrl+Z and Ctrl+Y undo and redo in the document history.
- **Below a table.** Because a line right under a table belongs to it in
  markdown, every way out downward lands below a blank line: on the next text
  when a blank line is there, else Zettelblock adds the blank line at that
  moment (never when a file opens). A click in the space below a table that
  ends the file adds a blank line and a line to type on. A click or
  double-click in the page margin left or right of a table closes the cell
  editor, so the cell shows rendered, and keeps the view where it is: the
  cell stays selected, and a second Esc or Down leaves below, but such a
  click never selects the document. Text typed or pasted on an empty line
  right under a table gets a blank line above it in the same step, while a
  line that starts with `|` is a row added by hand and stays.
- **Paste a block of cells.** The clipboard holds a block when it has
  tab-separated text (from a spreadsheet, or a copied web or document table),
  comma-separated lines (two or more lines, the same number of fields in
  each, no comma followed by a space), or an HTML table. Ctrl+V in an open
  cell or on selected cells fills cells from there, adds rows and columns
  when the block is larger, escapes pipes, and turns line breaks into
  `<br>`, all as one undo step. On a normal line in a markdown view, the
  block becomes a new table with its first row as the header, with a blank
  line where text touches it. One line of cells, one value, and Paste as
  plain text stay a normal paste.
- **Add rows and columns.**
  - A thin "+" bar below the last row adds a row at the end, and a thin "+"
    bar right of the last column adds a column at the end. Both show on hover
    only.
  - Between rows and between columns, a small "+" marker appears on hover at
    the border, and a click on it inserts a row or column there.
  - The cell context menu has: Insert row above, Insert row below, Insert
    column left, Insert column right, Delete row, Delete column, Align column
    (left, center, right), Edit as markdown. A right-click on selected text
    in the open cell shows the text menu instead (Cut, Copy, Paste, format).
- **Select cells.**
  - Drag across cells to select a rectangle, and Shift+click to extend the
    selection.
  - A click on the handle at the left of a row or above a column selects the
    whole row or column.
  - Backspace or Delete clears the text of the selected cells. When the
    selection covers whole rows, Backspace deletes those rows, and when it
    covers whole columns, Backspace deletes those columns, but a table always
    keeps its header row and at least one column.
  - Ctrl+C copies the selected cells as tab-separated text.
- **Move rows and columns.** Drag a row handle up or down, or a column handle
  left or right, and a lifted copy follows the pointer while an accent line
  shows the drop place. A move starts after about 4 px, so a click without
  movement selects. When whole rows or columns are selected, a drag on one of
  their handles moves them together. The header row does not move and no row
  moves above it, while columns keep their alignment. Esc cancels the drag,
  and a drop at the old place changes nothing. A move is one structural edit
  (one undo step), after which the moved rows or columns stay selected.
- **Handles and the width handle.** The row handles and the row "+" markers
  sit in a 16 px strip left of the table, while the width handles sit 48 px
  outside the text column (section 5), so the two never overlap.
- **Edit as markdown** (context menu) shows the raw source of that one table
  until the cursor leaves it.
- **Wide tables.** Cell text breaks between words, and a word longer than 30
  characters (a URL, pasted code) breaks inside its column, in the drawn cell
  and in the cell editor, instead of making the column wider. A table that is
  still wider than the text column scrolls sideways inside its own box, with
  a slim scrollbar, while the left table edge stays on the column edge. Tab
  and the arrow keys scroll the focused cell into view, and the row handles
  stay at the left edge of the box while the table is scrolled.
- **The box.** The border and the 8 px corners belong to the scroll box, not
  to the table. Because the box clips the table, a scrolled wide table always
  shows a closed box with four rounded corners, with the cut columns hidden
  inside it, and the table has no outer border of its own. The scrollbar sits
  inside the box at its bottom edge, inset from the corners, and a table that
  fits makes the box exactly as wide as the table. The handles, the "+"
  markers, and the add bars live in a gutter around the box: they follow the
  visible part of the table, and the add bars follow the box.
- **Column widths and row heights.** The user can size the grid, but the
  sizes are not part of the file because markdown and CSV have no place for
  them, so they stay in Zettelblock's view state (section 15).
  - Hovering within 4 px of the right border of a column (in any row, in the
    visible part of the box) shows a thin accent line on that border and
    turns the pointer into the column-resize cursor. A drag then sets the
    width of that column, down to a minimum width of 48 px.
  - Hovering within 4 px of the bottom border of a row shows a horizontal
    accent line and the row-resize cursor, and a drag sets the height of that
    row, although a row is never shorter than its content.
  - A double-click on a column border makes the column fit its content (the
    widest cell on one line, at most 480 px), while a double-click on a row
    border sets the row back to the automatic height.
  - At the first column resize, the grid keeps the current width of every
    column so that the other columns do not jump, and from then on the table
    uses fixed column widths, with cell text wrapping inside them.
  - A table without dragged widths measures its automatic column widths once,
    when it is drawn, and keeps them. It measures again when the file opens,
    when a row or column is added or removed, on Reset, when Render HTML is
    switched, or when the text column gets another width. A click, typing,
    leaving a cell, or an agent's text edit never moves a column, and text
    wraps inside the columns. The measured widths are not stored.
  - Undo and redo in an open cell scroll the document only when the caret
    is out of view, and then only as far as the caret needs.
  - Structural edits keep the sizes: an inserted column gets 120 px, an
    inserted row gets the automatic height, and deleted or moved rows and
    columns take their sizes with them. The edit carries the sizes from
    before and after it, so undo and redo give back the sizes together with
    the text.
  - An edit from outside the grid (an agent, the disk) that changes the
    number of columns keeps each width with its header text, and an empty or
    repeated header keeps the width at its position if the text there is
    the same. A new column gets 120 px, while removed columns lose their
    width.
  - The cell context menu has "Reset column widths and row heights", which
    is on only when the table has sizes and measures the automatic widths
    again.
  - The resize zones are inside the box, so they never cover the row
    handles, the "+" markers, the add bars, or the width handles of the text
    column. A press in a resize zone neither opens the cell editor nor starts
    a cell selection, and Esc during a drag gives back the old size.
  - The same sizing works in the CSV grid (section 17.4).
- **Search.** When a Ctrl+F match is in a table, the Editor opens that cell
  and selects the match in it, while the focus stays in the search field.

### 12.2 Rules for the source text

- A cell edit changes only the text range of that cell and does not reformat
  the table, so agent diffs stay small.
- A structural edit (insert, delete, align) rewrites the whole table in a
  normalized form: one space inside each pipe, columns padded to equal width,
  and the delimiter row with the alignment colons.
- A `|` that the user types in a cell is stored as `\|`.
- Changes from agents or from disk update the grid in place, and the cell
  with the cursor keeps focus and its cursor position when its text did not
  change.
- Agent operations (section 6.3) keep working on the plain text.

## 13. Remappable shortcuts

### 13.1 What the user sees

Settings, Shortcuts (section 19.5) has one row for each action, which shows the
action name, the current key chord, and a reset button, and the id of the
section is `keyboard`. A click on a chord records the next key chord the
user presses: Esc cancels the recording, and Backspace in recording mode
removes the binding. If the chord is already in use, the dialog names the
other action and offers "Replace" (the other action loses the chord) or
"Cancel". A "Reset all" button at the top, above the list, restores the
defaults.

A search field sits at the top left, on the line of Reset all, and filters
the list by the action name and by the chord while the user types. Case and
spaces do not matter, so "bold", "ctrl+b", and "Ctrl + B" all find Bold.
Recording, Replace, and Reset work inside the filtered list, and the filter
stays after a change. A clear button empties the field, Esc in the field
clears the search, and the next Esc closes Settings. When nothing matches,
the list says `No shortcut matches "text".`, and a live region tells screen
readers the number of matches.

A chord needs Ctrl or Alt, except F1 to F12, and Ctrl+1 to Ctrl+9 (go to
tab N) show in the list but stay fixed.

| action | default | owner |
|--------|---------|-------|
| `newTab` | Ctrl+N | Shell |
| `openFiles` | Ctrl+O | Shell |
| `save` | Ctrl+S | Shell (the Editor flushes first, see section 6.3) |
| `saveAs` | Ctrl+Shift+S | Shell |
| `closeTab` | Ctrl+W | Shell |
| `reopenClosedTab` | Ctrl+Shift+T | Shell |
| `nextTab` | Ctrl+Tab | Shell |
| `previousTab` | Ctrl+Shift+Tab | Shell |
| `settings` | Ctrl+Comma | Shell |
| `zoomIn` | Ctrl+Plus | Shell |
| `zoomOut` | Ctrl+Minus | Shell |
| `zoomReset` | Ctrl+0 | Shell |
| `find` | Ctrl+F | Editor: the find row only |
| `findReplace` | Ctrl+H (macOS Cmd+Option+F) | Editor: the find and replace rows |
| `widthNarrower` | Ctrl+Alt+Left | Editor |
| `widthWider` | Ctrl+Alt+Right | Editor |
| `widthFull` | Ctrl+Alt+F (macOS Cmd+Option+W) | Editor |
| `undoAgentChange` | Ctrl+Alt+Z | Editor: Undo agent change (section 3.5) |
| `redoAgentChange` | Ctrl+Alt+Shift+Z | Editor: Redo agent change (section 3.5) |
| `agentHistory` | none (Cmd+Option+H hides the other apps on macOS) | Editor: the History list (section 3.5) |
| `bold` | Ctrl+B | Editor: format (section 5) |
| `italic` | Ctrl+I | Editor: format (section 5) |
| `strikethrough` | Ctrl+Shift+X | Editor: format (section 5) |
| `highlight` | Ctrl+Shift+H | Editor: format (section 5) |
| `inlineCode` | Ctrl+E | Editor: format (section 5) |
| `link` | Ctrl+K | Editor: the link popup (section 5) |
| `heading1` to `heading6` | Ctrl+Shift+1 to Ctrl+Shift+6 (macOS Cmd+Option+1 to 6) | Editor: format (section 5) |
| `normalText` | Ctrl+Shift+0 (macOS Cmd+Option+0) | Editor: format (section 5) |
| `bulletList` | Ctrl+Shift+8 | Editor: format (section 5) |
| `numberedList` | Ctrl+Shift+7 | Editor: format (section 5) |
| `taskList` | Ctrl+Shift+9 | Editor: format (section 5) |
| `quote` | Ctrl+Shift+. | Editor: format (section 5) |
| `pastePlainText` | Ctrl+Shift+V | Editor: Paste as plain text (section 19.6) |
| `toggleLineNumbers` | none | Editor: show or hide line numbers (section 5) |
| `toggleWordCount` | none | Editor: show or hide the word count (section 5) |

Find and Find and replace are separate: the same chord again closes the bar,
the other chord switches the mode, and Esc closes the bar too and gives the
focus back to the text. The bar (`web/src/search.ts`) is a card at the top of
the text column.

- **Layout.** The card has the labels "Find" and "Replace", with Find above
  Replace and both fields the same width. It shows the match count ("2 of
  12"), the options match case, whole word, and regular expression as word
  chips, and Replace as a swap icon (two arrows in opposite directions, and
  Replace all is the icon with "All").
- **Narrow panes.** The card adapts through a container query, so the query
  always ends before the match count. Below 400 px the visible labels give
  way (the fields keep their names for screen readers), and below 300 px the
  buttons move under the field. In the smallest pane the field icons give
  their room to the count, while the field keeps room for a few letters and
  the chips end with an ellipsis (`findNarrowCheck`).
- **Keys.** Enter and Shift+Enter step, while in the replace field Enter
  replaces one and Ctrl+Enter (Cmd+Enter) replaces all, and the tooltips name
  the keys. Because the bar sits on the CodeMirror search state, F3 and the
  table search keep working.
- **macOS.** The defaults use `cmd` (section 18.3.8), with two exceptions: Cmd+H
  hides the app, so Find and replace is Cmd+Option+F, and full width moves
  to Cmd+Option+W.

The format chords (section 5) leave Ctrl+1 to Ctrl+9 to the tabs and Ctrl+H to
Find and replace. The headings and Normal text use Ctrl+Shift with a digit,
next to the lists on Ctrl+Shift+7, 8, and 9, and not Ctrl+Alt with a digit,
because Windows reports AltGr as Ctrl+Alt, so on a German layout Ctrl+Alt+2, 3,
and 0 type ², ³, and }. On macOS the chords are Cmd+B, Cmd+Shift+8, and so on,
but the headings and Normal text use Cmd+Option with the digit, because
Cmd+Shift+3, 4, 5, and 6 take screenshots. Known limits:

- Windows can take Ctrl+Shift+0 for itself: when a computer has more than
  one input language and the switch between them uses Ctrl+Shift (a common
  setting), Windows does not give Ctrl+Shift+0 to the app, so Normal text
  does not work by default. The user can then give it another chord in
  Settings, Shortcuts, or set the Windows switch to another key.
- Ctrl+I replaces the CodeMirror chord "select the parent syntax node".
- Shift changes the character of a digit or the period by layout, so a
  chord of Ctrl+Shift (Cmd+Shift) with a digit or the period uses the key
  position (section 13.2).

### 13.2 Chord format

A chord is a lowercase string made of the modifiers in the order `ctrl`,
`alt`, `shift`, then the key, joined with `+`, as in `ctrl+w`,
`ctrl+shift+tab`, `ctrl+alt+minus`, and `f5`. Key names come from
`KeyboardEvent.key`, so the user's keyboard layout (for example German
QWERTZ) decides them. The `+`, `=`, and numpad add keys are `plus`, the `-`
and numpad subtract keys are `minus`, the comma is `comma`, and the period is
`period`, while letters and digits are lowercase. Two cases use the key
position (`KeyboardEvent.code`) instead of the character: Option with a
letter or a digit on macOS, and Ctrl+Shift (Cmd+Shift) with a digit or the
period. That is why Ctrl+Shift+8 is `ctrl+shift+8` and Ctrl+Shift+. is
`ctrl+shift+period` on every layout.

### 13.3 Messages and storage

- The Shell owns the keymap and stores it in settings.json as `keymap`
  (action to chord, or null for no binding).
- In `updateSettings`, the chord value `"default"` restores the default chord
  of that action, and a chord that two actions would share is an error that
  names the other action, unless the same call gives that action a new chord.
- Shell to Editor: `{ type: "keymap", forward: [chords], editor: { find,
  findReplace, widthNarrower, widthWider, widthFull, undoAgentChange,
  redoAgentChange, agentHistory, bold, ..., quote } }`. The `editor` object has
  every Editor action of section 13.1, also the 17 format actions, and the
  Shell sends it after `ready` and after each change. The Editor forwards every
  chord in `forward` as `shortcut` with that chord string and binds its own
  actions to the chords in `editor`, while a chord that is in neither list goes
  to CodeMirror as normal.
- The Shell maps a forwarded chord to its action.
- `getSettings` and `updateSettings` (section 11.6) include `keymap`.

## 14. New tabs and renaming

### 14.1 Where a new tab goes

Section 3.2 describes untitled-tab storage, recovery and closing behaviour.
The `newSheet.location` setting controls whether a new tab creates a file.

Settings, Files (section 19.5) has a "New sheets" row with three choices, the
default first.

1. **Ask every time** (default). Ctrl+N, the new tab button and `zblock new`
   without a path open an untitled tab. Ctrl+S opens Save As.
2. **Folder of the current tab.** If no tab has a file, the fixed folder is
   used instead.
3. **A fixed folder.** The row shows the folder and a "Change" button that
   opens a folder picker. The default is `Documents\Zettelblock`, which the
   Shell creates when it is needed.

Only a missing or unknown value means "ask", so a location that the user
chose stays (also in older settings files).

With choices 2 and 3, Ctrl+N creates an empty file `Untitled.md` in that
folder at once (`Untitled 2.md`, `Untitled 3.md` if the name is in use) and
opens it as a normal tab with autosave. The settings key is `newSheet`:
`{ location: "currentFolder" | "fixedFolder" | "ask", folder }`.

### 14.2 Rename

- A double-click on a tab title, or "Rename" in the tab context menu, makes
  the title an inline text box with the file name selected without the
  extension. Enter renames the file on disk, Esc cancels, and focus loss
  commits.
- If the user types no extension, the Shell keeps the extension of the file
  (`.md` for a markdown file, `.txt` for a text file). It rejects invalid
  file names and names that already exist in the folder, and shows the
  reason under the tab.
- The Shell flushes a pending autosave, renames the file, moves the watcher
  to the new name, and sends `saved` with the new path to the Editor, while
  the watcher must not report the rename as a delete.

### 14.3 Clean up

When the user closes a tab whose file Zettelblock created with Ctrl+N in this
run, and the file is still empty, the Shell deletes that file, but it never
deletes any other file.

### 14.4 Control channel and MCP

- `new` takes an optional `path`, and without `path` it follows section 14.1,
  except that "Ask every time" makes an untitled tab (section 3.2), because an
  agent cannot answer a dialog. The new sheet stays in the background unless
  the agent asks for `focus` or `front`, as for `open` (section 7).
- The control method `rename` with `tabId` and `name` (a file name, not a path)
  returns the new `TabInfo`. The MCP tool is `rename_file`, and the CLI
  command is `zblock rename <tab>
  <name>`.

## 15. Restore scroll and cursor positions

When Zettelblock starts and restores its tabs, each tab comes back at the scroll
position and cursor that it had.

- Editor to Shell: `{ type: "viewState", docId, state }`, sent about 1 s after
  the scroll position or the selection of a view stops changing, where `state`
  is `{ anchor: {line, column}, head: {line, column}, topLine, topOffset }`.
  `topLine` is the first visible document line (1-based), and `topOffset` is
  how many pixels of that line are above the top edge of the view.
- The Shell keeps the last `state` of each tab and stores it with the tab path
  in settings.json (debounced, like the other settings), so a crash loses at
  most the last few seconds.
- Shell to Editor: `open` gets an optional `viewState`. After the first layout
  the Editor restores the selection and then scrolls so that `topLine` is at
  the top, minus `topOffset`. If the file changed while Zettelblock was
  closed, the Editor clamps lines and columns to the document, and it never
  throws on a bad state.
- Line-based positions survive edits above and below better than pixel
  positions, and they also stay correct when the theme, zoom, or column width
  changed while Zettelblock was closed.
- **Table sizes (section 12.1).** `state` also has `tables`, an object from a
  table key to `{ w, h }`, in which `w` is the list of column widths in CSS
  pixels (null for automatic) and `h` the list of row heights (null for
  automatic). The key is `<index>|<header>`, made of the position of the table
  among the tables of the file (0-based) and the text of its header line (at
  most 200 characters). A CSV or TSV file has one table with index 0.
  - The Editor reads `tables` from the `viewState` of `open` before it
    builds the view, so a table shows in its sizes at once.
  - When no key matches a table, the Editor uses the one entry with the same
    header text, if there is exactly one (a table above was inserted or
    deleted), and stores it under the new key.
  - When the list of widths or heights has a different length from the
    table, the Editor cuts it or fills it with the defaults.
  - When the Editor sends `viewState`, it drops the entries whose key matches
    no table of the document any more.
  - The Shell stores `state` as it is and keeps its unknown fields.
  - **After a close.** Because the view states hold only the open tabs, the
    Shell keeps, when a tab with a path closes, the `tables` of its last
    `state` (only that field) in `closedTables` of settings.json as
    `{ "<path>": { "tables": {...}, "closed": <unix ms> } }`, for the 100
    most recently closed files (`zettelblock_core::closed_tables`). An open
    of the path takes the entry out, and when that open brings no view state,
    it sends `{ tables }` as the `viewState` of `open`, so the Editor restores
    the sizes as above, also after a restart. The log gets no path and no
    text, and `shell-tauri/tests/closed_tables.py` checks all of this.

## 16. Spell check

Zettelblock does not use the spell check of the webview, because WebView2
checks only one language, which is fixed at start. The Shell checks the text
itself, which lets the user check several languages at once. This section
names the Windows Spell Checking API (`ISpellCheckerFactory`,
`ISpellChecker`), and section 18.3.9 names the checkers of macOS and Linux.

### 16.1 Settings

- Settings key `spellcheck`: `{ enabled, languages, words }`.
  - `languages` is a list of BCP-47 tags, for example `["de-DE", "en-US"]`,
    and its default is the user's Windows preferred languages that the spell
    checker supports.
  - `words` is the personal word list ("Add to dictionary"), which Zettelblock
    keeps in its own settings without writing to the Windows user dictionary.
- Settings, Spell check (section 19.5) shows the switch, the languages as a
  checklist (from `spellInfo`: on Windows the languages that
  `ISpellCheckerFactory.SupportedLanguages` reports), the hint to add languages
  for the platform, and the personal word list with a remove button for each
  word.

### 16.2 Checking

- The Shell owns the checkers, and on Windows it creates one `ISpellChecker`
  for each chosen language, while section 18 names the checker of macOS and
  Linux. It checks on a background thread and never blocks the UI thread.
- A word is an error only when every chosen language reports it and it is
  not in `words` or in the ignore list of the running app.
- The Editor checks only prose, so it skips inline code, fenced code,
  frontmatter, math, URLs, link targets, wikilink targets, and HTML.
- The Editor checks the visible lines plus a margin 300 ms after the last
  change or scroll, caches the results for each line text, and draws errors
  as a wavy underline in the theme colour `--spell`.
- The Editor turns off the native spell check of the webview
  (`spellcheck=false`), so no second set of underlines appears.
- Each chunk is the text of one line in which every character that is not
  prose is a space, so chunk offsets are line offsets. Table lines are
  checked like other lines: the grid underlines the words in its cells, and
  an open cell editor checks its own text. The Editor keeps the results for
  each chunk text and drops results from before a `spellChanged`.
- When `settings.spellcheck` is false, the Editor shows no underlines and
  sends no `spell` requests.

### 16.3 Messages

| direction | message | fields |
|-----------|---------|--------|
| Editor to Shell | `spell` | `reqId`, `chunks`: `[{ id, text }]` |
| Shell to Editor | `spellResult` | `reqId`, `results`: `[{ id, errors: [{ start, length }] }]` (UTF-16 offsets in the chunk) |
| Editor to Shell | `spellSuggest` | `reqId`, `word` |
| Shell to Editor | `spellSuggestResult` | `reqId`, `suggestions` (up to 8, merged from all languages in language order) |
| Editor to Shell | `spellAdd` / `spellIgnore` | `word` |
| Shell to Editor | `spellChanged` | none. The languages or the word list changed, so the Editor checks again. |

### 16.4 Context menu

A right-click on a marked word opens the editor menu with the spelling
entries on top: the first 3 suggestions (a click replaces the word as a user
edit. "No suggestions", greyed, shows when there are none), then "Spelling ›"
with all suggestions (up to 8), "Add to dictionary", "Ignore" and "Spell
check…", which opens Settings at the spelling section. A divider follows, and
then the editor menu of section 19.6. On a correct word the editor menu has no
spelling entries, and this holds in every pane, in untitled tabs and in table
cells. The menu listens with a plain DOM listener on the editor content, not
through CodeMirror's event handlers, because CodeMirror skips an event that
is already prevented and a release build of the Tauri shell prevents every
contextmenu event first, so with a CodeMirror handler the edit menu opens
instead. Harness `rightClickCheck` tests it with the event prevented, as in a
release build.

### 16.5 Agents

`getSettings` and `updateSettings` include `spellcheck` (section 11.6), but
there is no spell check tool for agents.

## 17. File types and view modes

Next to markdown, Zettelblock opens plain text, logs, data and config files, and
CSV files. Each tab has a view mode, which the user can change at any time, so
one file can show in more than one way. Zettelblock does not become a code
editor, though: it has no file types for source code.

### 17.1 View modes

| mode | what the user sees |
|------|--------------------|
| `markdown` | Live preview (sections 5 and 12). |
| `plain` | Exactly the file content, with no markdown styling, while data and config files get syntax colours. |
| `table` | A grid of the records of a CSV or TSV file (section 17.4), only for `.csv` and `.tsv`. |

### 17.2 File types

The Shell decides the default view mode from the file extension.

| extensions | default mode | syntax colours | font | spell check |
|------------|--------------|---------------|------|-------------|
| `.md` `.markdown` `.mdown` `.mkd` `.mkdn` `.mdx` | `markdown` | markdown | text | prose (section 16.2) |
| `.txt` `.text` | `plain` | none | text | all words, except URLs, e-mail addresses, and paths |
| `.log` | `plain` | none | code | off |
| `.json` `.jsonc` | `plain` | JSON | code | off |
| `.yaml` `.yml` | `plain` | YAML | code | off |
| `.toml` | `plain` | TOML | code | off |
| `.ini` | `plain` | INI | code | off |
| `.xml` | `plain` | XML | code | off |
| `.csv` `.tsv` | `table` | none | code in `plain` | off |

- An untitled tab is markdown.
- A file with another extension (from "All files" in Ctrl+O, a drop, or
  `zblock open`) opens in `plain` mode with no syntax colours and the code
  font. Zettelblock shows it, but the Ctrl+O filter, "Open with", and the
  documentation list only the types in the table.
- "Text font" is the theme text font (Segoe UI Variable, or the serif font of
  `papier`), and "Code font" is Cascadia Code.
- Spell check in a file follows its type, not its view mode, so a `.md` file
  in `plain` mode checks all words, like a `.txt` file, while in `table` mode
  spell check is off. The setting of section 16.1 turns all of it off.
- The language support for syntax colours comes from
  `@codemirror/language-data` (already in the bundle), which the Editor loads
  on demand, and `.jsonc` uses the JSON language.

### 17.3 Switch the view mode

- **Tab context menu.** A "View as" submenu offers three radio items (Markdown,
  Plain text, Table), and Table is on only for `.csv` and `.tsv` files that are
  not too large (section 17.4). Untitled tabs have the submenu too, and below
  it a markdown tab has the checkmark "Render HTML" (section 5.1).
- **Tab tooltip.** The tooltip shows the full path and, on a second line, the
  view mode ("Plain text view"). There is no other indicator in the tab,
  because the file extension in the title and the content itself show the
  mode.
- **Persistence.** When the user (or an agent) picks a mode that is not the
  default of the extension, the Shell stores it in settings.json under
  `viewModes` (path to mode), and when the user picks the default again, the
  Shell removes the entry. Restored tabs and new opens of the same path use
  the stored mode.
- **Rename and Save As.** When the extension stays the same, the tab keeps
  its mode and a stored entry moves to the new path, but when the extension
  changes, the tab gets the default mode of the new extension and the old
  entry goes away.
- A switch keeps the selection and the first visible line (section 15
  positions), so the text under the cursor stays in view.

### 17.4 CSV and TSV in table mode

The table mode reuses the grid of the GFM table editor (section 12.1), with
cells that edit in place, the cell selection, insert, delete, and move of rows
and columns, Tab and Enter navigation, undo in the document history, and the
sideways scroll, while the file stays plain CSV or TSV.

- **Dialect.** `.tsv` uses the tab as the delimiter. For `.csv` the Editor
  detects the delimiter from the first 50 records by picking, among comma,
  semicolon (Excel in German and other locales), tab, and vertical bar, the
  one with the most equal counts per record outside quotes, and a tie or an
  empty file gives a comma. The Editor keeps the delimiter while the tab is
  open. Quotes follow RFC 4180, so a field in double quotes can hold the
  delimiter, line breaks, and `""` for one quote.
- **Model.** The table model (`table-model.ts`) gets a dialect object. While
  the GFM dialect uses the GFM functions, the CSV dialect has its own parse,
  escape, and serialize functions, and the grid controller calls the dialect
  instead of the GFM functions. The first record is the header row, which
  shows in bold and does not move, like in a GFM table.
- **Cell edits.** A cell edit changes only the text range of that field, and a
  field gets double quotes when its new text holds the delimiter, a quote, or a
  line break, while a field that had quotes keeps them. Cells show their text
  as is, with no markdown rendering, and a field with line breaks shows them.
  The cell editor keeps them, but Enter moves to the next row, like in section
  12.1, and Alt+Enter (Option+Enter on macOS) adds a line break to the field.
- **Structural edits** (insert, delete, move) write the records again, with the
  fields as they are, joined with the delimiter, one record per line. Short
  records get empty fields up to the column count, and the file keeps its final
  line break if it had one. Because the Shell keeps the line endings and the
  encoding (section 3.1), Excel files in ANSI (Windows-1252) stay ANSI.
- **No alignment.** In CSV the context menu has no Align and no "Edit as
  markdown" item.
- **Width.** In table mode the grid uses the full window width minus the
  56 px margins (section 11.4), and the column width setting does not apply.
- **Size limit.** The grid builds a DOM element for every cell, and every
  edit parses the records again and compares all cells, so 72,000 cells
  (1,000,000 characters) open in about 5.6 s, and an edit takes about 0.8 s.
  The limit is 350,000 characters. Measured on the test page (best of three,
  five columns), 100,000 characters (7,700 cells) open in 0.37 s with an
  edit in 39 ms, 150,000 characters (11,400 cells) open in 0.95 s with an
  edit in 73 ms, and 349,000 characters (26,000 cells) open in 2.5 s with an
  edit in 88 ms. A CSV or TSV file with more than 350,000 characters (about
  350 KB) therefore opens in `plain` mode, and the Editor shows a one-line
  notice at the top of the view: "This file is too large for the table view.
  It shows as plain text." The Shell checks the length when it opens the file
  and when the user switches the mode, and the Table item in the "View as"
  menu is off for such a file. An agent that asks for `table` gets `plain`
  and `tooLarge: true` in the reply.

### 17.5 Plain mode

- The Editor uses CodeMirror with no markdown language, no live preview, and no
  table grid, while data and config files get the language of section 17.2 for
  syntax colours, in the colours of the code blocks in markdown.
- **Growing files.** When a disk change comes in and the view shows the end
  of the document, the view scrolls to the new end after the merge, so a log
  that an agent or a program writes to stays in view at its end. When the
  user scrolled up, the scroll position stays (section 3.3).
- Agent operations (section 6.3) work in all modes, because they work on the
  text, but `outline` and `scrollTo` with a heading find headings only in
  `markdown` mode.

### 17.6 Messages

Shell to Editor:

| type | fields | effect |
|------|--------|--------|
| `open` | fields `mode`, `fileType`, `tooLarge` | `fileType` is the lowercase extension without the dot (`"csv"`), or null, and `tooLarge` is true when the Shell changed `table` to `plain` (section 17.4). |
| `mode` | `docId`, `mode`, `fileType`, `tooLarge` | Switch the view mode of an open view. The Shell also sends it after a rename or Save As that changes the extension. |

The Editor needs no reply, because the Shell decides the mode, also for the
size limit.

### 17.7 Shell, control channel, CLI, and MCP

- **Ctrl+O and Save As.** The filter has "All supported files" first, then
  Markdown, "Text and logs", "Data and config", "CSV and TSV", and "All
  files", and Save As keeps `.md` as the default extension for an untitled
  tab.
- **Open with.** `--register` adds Zettelblock to "Open with" for every
  extension in section 17.2, and `--unregister` removes all of them.
- **Drag and drop** opens any file in the default mode of section 17.2.
- **Links.** A relative link in a markdown document to a file with an extension
  of section 17.2 opens it in a tab, while wikilinks find and create only `.md`
  files.
- **Control channel.** `TabInfo` gets `mode` and `tooLarge`, and `open` takes an
  optional `mode` for all its paths. The method `setViewMode` takes `tabId`
  (optional) and `mode` and returns `{ tab: TabInfo }`, and it is an error to
  ask for `table` for a file that is not `.csv` or `.tsv`.
- **CLI.** The CLI has `zblock open <files...> [--mode markdown|plain|table]`
  and `zblock mode [tab] <markdown|plain|table>`, and `zblock tabs` shows the
  mode.
- **MCP.** `open_files` gets an optional `mode`, and the tool `set_view_mode`
  takes `path` or `tabId`, and `mode`. The server instructions and tool
  descriptions name the supported file types.

## 18. Cross-platform shell (Tauri)

### 18.1 Systems and webviews

Zettelblock runs on Windows, macOS, and Linux with one shell in Rust, built
with Tauri v2, which lives in `shell-tauri/`. The web layer (`web/`) is one
app for all three systems and also holds the window UI: the tab strip, the
logo, Settings, and the dialogs. This section describes how the Rust shell
implements the contracts of sections 3, 6, 7, and 11 to 17 on each system.

- **Tauri version.** Tauri 2.12 with the wry runtime, which uses the webview
  of the system. The build pins minor versions.
- **Webviews.**
  - Windows 10 and 11: WebView2 (Chromium, evergreen).
  - macOS 13 and later: WKWebView (the Safari engine).
  - Linux: WebKitGTK 4.1 (Ubuntu 22.04 and later, Debian 12 and later,
    Fedora 39 and later). The CSS uses only features of WebKitGTK 2.44.

### 18.2 Parts and folders

```
shell-tauri/
  Cargo.toml                Cargo workspace
  crates/zettelblock-core/  no UI: files, watcher, settings, links, guards,
                            tab model, protocol types, control channel,
                            the Hunspell spell check of Linux
  crates/zblock/            the zblock command line and `zblock mcp`
  app/                      the Tauri app (package zettelblock-app, binary
                            zettelblock): tauri.conf.json, capabilities, icons,
                            the installer, the spell check of Windows and macOS
  tests/                    live checks that run the real app on a named instance
```

```
 MCP client  ──stdio MCP──▶ zblock mcp ───┐
 agents, terminal ───────▶ zblock open ──┤  control channel (JSON lines)
 Explorer, Finder, file manager ─▶ app ─┤  Windows: named pipe
                                        │  macOS, Linux: Unix domain socket
                                        ▼
                       Zettelblock app (Rust, Tauri v2)
            files, watcher, settings, spell check, control server
                                        │  invoke (web to Shell)
                                        │  Channel (Shell to web)
                                        ▼
         web layer: CodeMirror editor and window UI, in the system webview
```

The ownership rules of section 2.1 hold on every system: the Shell owns the
disk, and the Editor owns the text in memory and does the merge.

### 18.3 The Rust side

#### 18.3.1 Read and write files (sections 3.1, 3.2, 17.4)

- The Shell reads and writes files in `zettelblock_core::document_file`. It
  detects a UTF-8 BOM, a UTF-16 LE or BE BOM, and strict UTF-8, and any other
  bytes use a legacy code page: on Windows the ANSI code page of the user
  (`GetACP`), on macOS and Linux Windows-1252. The crate `encoding_rs`
  decodes, but it cannot encode UTF-16, so the Shell writes UTF-16 itself.
- The line ending of a file is the kind that most of its lines have, and a
  single CR becomes LF.
- **A write is atomic.** The text goes to a temporary file
  `.<name>.zb-<pid>-<n>.tmp` in the same folder, which reaches the disk
  (fsync) and then takes the place of the file. A crash, a full disk or a
  reader in the middle sees the old or the new text, never a mix, and other
  programs never see an empty file or no file.
  - Windows: the temporary file gets the creation time, the attributes (not
    read-only) and the access list (DACL) of the file, and then replaces it in
    one step, a rename with POSIX semantics (`FileRenameInfoEx`,
    `REPLACE_IF_EXISTS | POSIX_SEMANTICS`). `ReplaceFileW` keeps more (the
    file ID, other streams such as the download mark), but it moves the old
    file aside first, so a reader in that moment finds no file. The Shell
    therefore uses it only on a file system without POSIX rename (FAT, Windows
    before 10 1607), which the volume flag `FILE_SUPPORTS_POSIX_UNLINK_RENAME`
    tells. On NTFS a rename that answers "not supported" is retried and never
    handed to `ReplaceFileW`, because that path can leave a reader without the
    file for some milliseconds. A reader that opens the file in the instant of
    the rename without delete sharing can get a sharing violation and must try
    again, but it never gets "not found".
  - macOS and Linux: the temporary file is 0600 until it gets the mode and
    owner of the file, and then `rename` and an fsync of the folder follow. A
    symbolic link is followed, so it stays a link.
- **The in-place write is the fallback.** It serves a file with more than one
  hard link, a read-only file (where it reports the error), and a replace that
  fails, either because the folder takes no temporary file or because another
  program keeps the file open without delete sharing for 20 tries, 10 ms apart
  (about 200 ms). A reader holds a file only for moments, so it almost never
  blocks all 20 tries. A reader during an in-place write can see it half done,
  which is why the fallback is kept for a program that keeps the file open.
  The in-place write opens the file without truncation, writes, sets the
  length, and syncs, and a sharing or lock violation gets 10 more tries, 50 ms
  apart. On Windows it shares read access only. A full disk never falls back,
  so the old file stays.
- Before an in-place write that makes the file longer, the Shell reserves the
  room (`posix_fallocate` on Linux, `F_PREALLOCATE` on macOS, the new length
  on Windows, which allocates on NTFS). On a full disk the write then fails
  before it changes an old byte, so the file keeps its old text. Without the
  reservation, the write would overwrite the old text and stop in the middle.
  A file system that copies on write (APFS, Btrfs) can still fail in the
  middle of an overwrite, and the tab then keeps its text and stays dirty.
- Text that a legacy code page cannot hold changes the file to UTF-8.
- **Path identity.** Windows and macOS compare paths without case and after
  Unicode NFC normalization (`zettelblock_core::paths::path_key`), because
  macOS often gives file names in NFD, for example for German umlauts. Linux
  compares paths exactly.
- **One form of a path.** Every path that the app or zblock gets from a
  caller takes one form, `zettelblock_core::paths::full_path`: rooted, with
  "." and ".." resolved, and links kept. A path from a command line, of the
  app or of zblock, starts at the working folder (`paths::full_path_from`).
  The tabs keep their paths in this form, and a lookup of a tab by path uses
  it too.

#### 18.3.2 Watcher, echo suppression, delete and recreate (sections 3.3, 3.4)

- The crate `notify` watches with ReadDirectoryChangesW (Windows), FSEvents
  (macOS), and inotify (Linux). The Shell makes one watch for each folder, not
  recursive, and the tabs in that folder share it
  (`zettelblock_core::watcher`).
- An event is only a hint. Any event for a watched file name (create, change,
  remove, rename from, rename to) starts the 75 ms debounce for that path
  again, and after the debounce the Shell checks if the file exists and reads
  it. Coalesced FSEvents and rename events without a pair thus do no harm.
- `DiskSync` suppresses the echo of the Shell's own writes (section 3.3) with
  `lastWritten`, `lastSent`, the write counter, and the read generation.
- **Disk work without the state.** The main thread needs the app state for
  the events of the window (move, resize, focus), so no file work runs while
  that state is held. A disk change is read in two steps (`begin_read`, the
  read, `finish_read`), and a write of a tab has three: `DiskSync` makes a plan
  with the state, the check read and the write run without it, and
  `finish_write` records the result with the state again. Every write of a tab
  goes this way (an autosave, a save, a close, a rename, the quit, and the
  newer text for a deleted file that came back with an old text, which the
  read asks for as an effect and does not write itself), so a slow
  disk, a network share, or a cloud folder never holds up the window. One lock
  keeps the writes in order, and it is taken before the state, never after it.
  The tab marks the text of a running write, so a disk event in that time
  counts as the Shell's own, and a tab that moved to another file during the
  write keeps the state of its new file. The window does not ask for its theme
  while the state is held either, because that call waits for the main thread:
  the main thread reads the dark mode of the system at the start and on each
  `ThemeChanged`, and keeps it in the state.
- When the watcher loses events (a buffer overflow or an error), the Shell
  reads every watched path again.
- **A save checks the disk first.** A save, a close, a rename and the quit
  write the editor's text only when the disk holds a text that the tab knows:
  the Shell's own last write or the last disk text it sent to the editor. That
  is the check of the autosave too, so a change of another program that the
  watcher has not reported yet is never written over. Such a change goes to
  the editor as an `external`, which merges it, and the autosave then writes
  the result. Each of these steps also notes the tab's count of outside changes
  (`disk_version`) before it asks the editor for its text, because the flush of
  a pending autosave can find the change first. When the count moved, the text
  that the editor gave may not hold the change, and nothing is written. A check
  read that fails for another reason (a lock, no read access) does not stop the
  write, as with the autosave, and a write that fails too keeps the text in the
  tab. The outcomes:
  - A save of the page answers `{ ok: false, changedOnDisk: true }`, and an
    agent's save gets an error that says nothing was saved. A save shows no
    native dialog then.
  - A close keeps the tab open with the same reply or error. For a close by the
    user (the page's close, the close key, close others and close to the right)
    the external carries `reason: "close"`, and the page asks the user. Close
    others goes on with the next tab. A second close goes through, because the
    disk then holds a text that the tab knows, and a newer change of another
    program holds it back again.
  - A rename moves the file with the other program's text, and the merged text
    goes to the new name.
  - The quit does not stop. It keeps the text as a recovery copy (section 3.2),
    with the cause (`changedOnDisk`, `writeFailed` or `fileDeleted`) and the
    disk text that the edits started from.
  An external goes to the page in the same section under the state that moves
  the count, so a save or a close that sees the new count answers only after
  the page has the change, and its reason cannot miss a close that the change
  held back.
- **Recovery copies at the start.** A copy that the quit kept has the path of
  its file and a cause, and that makes it an offer. Before the tabs of the
  session open, the Shell loads the copies without its state and plans them
  (`unsaved::plan_start`). The newest offer of each file that exists stays
  in the state, its file opens too, and every open of that file carries
  `recovery` with the kept text and the cause, so the bar comes back after
  each start until the user chooses. Every other copy comes back as an
  untitled tab: an older offer of the same file, an offer whose file is gone
  or does not open, and any copy without a cause. An offer that becomes such
  a tab is written again first, in place and without its cause, under the
  name `recovered_` and the file's name, with the lowest free number before
  the extension when that name is taken (`recovered_notes 2.md`). Save As
  offers that name in the file's folder, and the system's dialog asks before
  it replaces a file.
- **The user's choice** comes as `recoveryAction`. `openSeparately` moves the
  copy into its own tab in the same way: the write comes first, so a failed
  write changes nothing, and a crash before the tab opens leaves a copy
  without a cause, which the next start opens as that tab. `discard` deletes
  the copy, and the page sends it only after its question. These are the
  only two ways an offer ends, and only `discard` deletes a copy: a close of
  the tab, a quit or a crash keeps it. The page then gets `recoveryDone`. A
  rename or Save As of the file's tab takes the offer to the new path. One
  choice runs at a time.
- **Polling.** A folder on a network file system, or a folder where the watch
  fails, is polled: every 2 s a thread of the watcher checks each watched file
  of the folder, not the other files in it. It compares the size and the
  modification time in full precision, and for two checks after a change it
  also compares a hash of the content. Some file systems keep the time in whole
  seconds or two seconds (FAT, some network servers), so a second change of the
  same size soon after the first can keep the time, and the content check
  catches it. The disk reads of a check run without the lock of the watcher,
  and the first look at a newly watched file is the poll thread's, at once, so
  an open reads nothing twice while the app holds its state. On Windows a
  folder whose path is longer than 260 characters gets its native watch
  through the `\\?\` form of the path, which has no such limit, and its events
  name the path of the tab.
- **Start of a folder watch.** The app opens and renames files while it holds
  its state, so the watcher makes no call to the system there: a new folder
  starts as polled. A start thread of the watcher, which owns the native
  watcher, then asks whether the folder is on a network and opens the native
  watch, so a share that does not answer holds up only that thread, and the
  folders that wait for it stay polled. When the native watch is up, the
  folder leaves the poll, and each of its watched files gets one hint, so the
  Shell reads it and compares it with the text it knows. A change during the
  handover thus reaches the tab, at worst twice, and a second read of an
  unchanged file does nothing. A folder whose native watch does not start (a
  network folder, a folder that went away, an error) stays polled, and an
  unwatch during the start ends the native watch that the start made. In such
  a folder the first look of the poll takes what the file holds then as its
  starting point, so a change made between the open and that look shows at the
  next change of the file or at the next save, which reads the disk first. The lock
  of the watcher's state is the last lock: nothing holds it while it calls the
  system or the app.
- **Rename (section 14.2).** A rename never replaces a file: Linux uses
  `renameat2` with `RENAME_NOREPLACE`, macOS uses `renamex_np` with
  `RENAME_EXCL`, and Windows uses `MoveFileExW` with no replace flag. A rename
  that changes only the case is allowed on Windows and macOS. The Shell moves
  the watch before the rename, so the old name does not show as a delete.

#### 18.3.3 Merge flow (sections 3.3, 6)

The merge flow is the same on every system: the Shell sends `external`, and
the Editor merges.

#### 18.3.4 Settings (sections 11 to 17)

- The settings are one JSON file, `settings.json`, with the keys `theme`,
  `themeName`, `keymap`, `spellcheck`, `newSheet`, `viewModes`, and the tabs
  with their view state. `zettelblock_core::settings` sanitizes the values when
  it loads them, and its unit tests cover that.
- Folders:

  | system | settings |
  |--------|----------|
  | Windows | `%APPDATA%\Zettelblock\` |
  | macOS | `~/Library/Application Support/Zettelblock/` |
  | Linux | `$XDG_CONFIG_HOME/zettelblock/` (default `~/.config/zettelblock/`) |

- The app writes no log file and logs to stderr. The webview keeps its data in
  the default folder of Tauri for the app identifier `app.zettelblock`, which
  is `%LOCALAPPDATA%\app.zettelblock\` on Windows.
- `ZETTELBLOCK_INSTANCE` adds `-<instance>` to the name of the settings
  folder, as in section 7. A development instance also gets its own webview
  data folder, `instances/<instance>` inside the default one, so the web
  engine of one instance never blocks another (WebView2 helpers live on after
  a kill).
- **Web view processes that hang.** On Windows the processes of a web view keep
  its data folder in use, and a new web view of the same folder waits for them.
  After a crash or a kill they can hang, and the new window then stays empty.
  When the app owns the control channel, a hang check starts on its own thread
  just before the window is built, because building the window already waits
  for the web view. The window and the check take the web view's data folder
  from one function, so the check always watches the folder that the window
  uses. If the page is not ready after 15 s, the check reads the
  process table twice, 3 s apart, and keeps looking for up to 60 s.
  `zettelblock_core::stale_webview` names the processes that hang: WebView2
  processes whose `--user-data-dir` is the app's own web view folder and whose
  app has ended, the same in both tables, with no processor time used in
  between. The check ends them, browser processes first, only when it can open
  every one of them for its end and none is already ending, and the log names
  the processes it ended. A web view that closes slowly but still works loses
  processes or uses processor time, so the check leaves it alone and the new
  window waits until it has closed. The check shows nothing, and on macOS and
  Linux it does not run. The unit tests of `stale_webview` cover each rule, and
  `stale_webview.py` and `quit_restart.py` test it on the running app.
- **Save and load.** `settings.json` is written 800 ms after the last change,
  to a temporary file that is synced and then renamed over the old file. A file that does not load as a whole is first
  moved to `settings.json.bad-<time>`, so the next save cannot overwrite it.
  From a JSON object every value that loads stays and only a bad value takes
  its default, so the agent switches that the user turned off stay off. A file
  that is not JSON gives the defaults with every agent switch off, because
  nothing says which ones the user allowed.
- **A settings change.** `zettelblock_core::settings_patch` holds one
  description of each setting that `updateSettings` takes: its key, the kind
  of its value, the agent action whose switch guards it, the refusal that only
  the user may lift (the update mode, and a highlight of 0 seconds), and the
  text that agents see in the MCP schema. `SettingsPatch::parse` checks a whole
  change against it before anything applies, so a bad field changes nothing,
  and its unit tests pin every accepted value, every error text and the order
  of the checks. The app's `updateSettings` checks a change with it, for an
  agent and for the Settings page alike, and gives it the spell check
  languages of the system and the keymap in use. A key that is no setting gets
  an error that lists the keys in the order of the table. The MCP server of
  zblock builds the schema of `update_settings` from the same table: the kind
  of each setting gives its shape, and the table gives every text, so the texts
  that agents see have one home.
- **Test hooks.** The control method `debug` (`eval`, `postFromEditor`,
  `posted`, `holdDiskEvents` and more) exists only in a debug build that runs
  a named instance. `holdDiskEvents` makes the Shell ignore the watcher's hints,
  so a test can change a file that a tab has not seen.
  Through `eval` a caller can do what the page can, which includes a change of
  the agent switches, so the method never reaches the user's own instance.
  Every test runs a named instance.

#### 18.3.5 Single instance and control channel (sections 7, 8)

- The control channel uses the protocol and the methods of section 7, and the
  control server is also the single-instance check. Zettelblock does not use
  the Tauri single-instance plugin.
- **Windows.** The channel is a named pipe,
  `Zettelblock.Control.<user>[.<instance>]`, which the test client in
  `tests/client/` uses too. The server uses `FILE_FLAG_FIRST_PIPE_INSTANCE`,
  `PIPE_REJECT_REMOTE_CLIENTS`, and a DACL that gives access only to the SID
  of the current user, and the client checks that the current user owns the
  server end before it sends data.
- **macOS and Linux.** The channel is a Unix domain socket:
  - Linux: `$XDG_RUNTIME_DIR/zettelblock/control.sock`, or
    `/tmp/zettelblock-<uid>/control.sock` without `XDG_RUNTIME_DIR`.
  - macOS: `$TMPDIR/zettelblock/control.sock`. `$TMPDIR` is a folder for each
    user, and the path stays shorter than the limit of 104 bytes.
  - An instance adds `-<instance>` to the socket name.
  - The folder has mode 0700 and the current user must own it. If not, the
    app does not start the server and logs the reason. The socket has mode
    0600.
  - The server reads the user ID of the peer (`SO_PEERCRED` on Linux,
    `getpeereid` on macOS) and closes a connection from another user.
  - An exclusive `flock` on `control.lock` in the same folder decides the
    first instance, and only that instance removes an old socket file and
    binds the new one.
- **Second start.** A second process connects, sends `open` with its paths,
  and exits. On Windows it first calls `AllowSetForegroundWindow` for the
  server process, so the window can come to the front.
- **macOS file opens.** Finder opens files with Apple Events, not with
  arguments, and Tauri gives them as `RunEvent::Opened`, at start and while
  the app runs.
- Requests run on the main thread through a queue.
- **Names.** `zettelblock_core::protocol` names every method of section 7
  (`Method`) and every operation of `editor` (`EditorOp`). The server reads
  them first (`protocol::Call`), and refuses a name that is neither before any
  other check, with the text the app and the page send for it (`Unknown method
  "<name>".` or `Unknown op "<name>".`), so nothing unknown reaches the app or
  the page, whatever the switches are. Core tests compare the two lists with the
  permission contract, with the operations of `web/src/agent.ts`, and with the
  method names of the test client in `tests/client/`.
- **Agent permissions (section 8.2).** `zettelblock_core::permissions` holds the
  table of agent actions of section 8.2. Its mapping from a method and an
  operation to their actions is a match over every `Method` and `EditorOp`, so a
  new one does not build until it has its switches. The control server checks
  the switches before a method runs, so `zblock` and its MCP server get the same
  `permissionDenied` error. It skips the check only for `open` and `window`
  (the two calls of the second start) from a client whose process is the
  app's own executable. It finds that from the process of the peer, never
  from the request or the peer's environment:
  - Windows: `GetNamedPipeClientProcessId` and the image path of the process.
  - Linux: the process ID from `SO_PEERCRED` and `/proc/<pid>/exe`. Each
    start of an AppImage runs from its own mount, so in an AppImage the
    executable must have the same bytes as the app's own.
  - macOS: `LOCAL_PEERPID` and `proc_pidpath`.

  After the switches, the server refuses what only the user changes
  (`permissions::agent_refusal`): the key `agentPermissions`, then
  `updateMode`, then `flashSeconds` 0, while an agent may set 1 to 5 seconds.
  Keyboard shortcuts have their own switch, `keymap`, which is off by default
  (`permissions::DEFAULT_OFF`, section 8.2). A missing switch takes its
  default, so an old settings file gets `keymap` off. The MCP schema of
  `update_settings` lists every action of `keymap::ACTIONS`.

  `resolveTab` has no switch. `zblock` uses it before a command on a tab,
  with `listTabs` as the fallback when the app answers `resolveTab` with the
  code `unknownMethod`, and it exits with 3 for `permissionDenied`. The Shell
  sends no `settingsSections` in `host`, so the Settings popup shows every section,
  Agent permissions too. The "agent permissions (8.2)" block of
  `tests/shell.cs` checks these rules against the app and `zblock`. A second
  start of the app (for example a file opened from the file manager) is the
  app's own client and not an agent, so its file opens while the agent switch
  `open` is off.

#### 18.3.6 Local images (sections 4, 11.7)

- The Tauri custom protocol `zettelblockfile`
  (`register_asynchronous_uri_scheme_protocol`) serves local images and
  media. The URL is:
  - Windows: `https://zettelblockfile.localhost/<url-encoded absolute path>`
    (with `use_https_scheme`, the `useHttpsScheme` option).
  - macOS and Linux: `zettelblockfile://localhost/<url-encoded absolute path>`.
- The Shell sends this base URL in `host` as `fileUrlBase` (section 18.4), and
  the Editor builds every local image URL from it.
- The protocol answers GET only and serves the known image and media types
  only, with `Cache-Control: no-cache` and the status codes 400, 403, 404,
  and 405. It also answers byte ranges (status 206), because WKWebView plays
  video only with range responses.
- **Network guard, fail closed.** `zettelblock_core::guard` checks every path
  before a read.
  - Windows: drive paths and plain UNC paths only, and a mapped network drive
    counts as a share (`GetDriveTypeW`). The guard walks from the root with
    `symlink_metadata`, resolves link text with the same prefix rules, and
    follows 16 links at most. A part that it cannot read blocks the image,
    except on an allowed share.
  - macOS and Linux: the guard walks from `/`. Before it reads anything in a
    folder, it checks the file system of that folder with `statfs`, and a
    network or automount file system blocks the image unless an open
    document is on the same mount. On macOS a file system counts as network
    when the flag `MNT_LOCAL` is not set or the type is `autofs`. On Linux the
    network types are `nfs`, `cifs`, `smb2`, `smbfs`, `9p`, `afs`, `ceph`,
    `fuse` (sshfs, GVfs, rclone), and `autofs`. At a symbolic link, the guard
    reads the link text and checks the new path from its root again (16 links
    at most). Any error blocks, except on an allowed mount.
  - The `statfs` check on the folder comes first, because a `stat` inside an
    automount folder starts the mount and thus a connection.
- Images from `https:` URLs are a matter of the web layer and the content
  security policy (CSP). The CSP in `tauri.conf.json` allows `img-src 'self'
  zettelblockfile: https://zettelblockfile.localhost https: data: blob:` and
  `media-src 'self' zettelblockfile: https://zettelblockfile.localhost`.
  `connect-src` allows only the IPC, so the page cannot `fetch` from the
  protocol: only image and media elements load local files.

#### 18.3.7 Links (sections 4, 11.7, 17.7)

- `zettelblock_core::links` (`LinkResolver`) does the wikilink search (the
  folder, then subfolders to depth 3), creates a missing target only inside
  the folder of the document, and refuses rooted names and `..`.
- The network rule follows section 18.3.6: UNC and device paths on Windows,
  network mounts on macOS and Linux.
- URLs: the Shell opens only `http` and `https` links with the default app
  (`tauri-plugin-opener`), and the navigation handler lets the webview load
  only the app origin.
- `openExternal` (section 19.4, from the Settings popup and About) takes
  `https` links, and `ms-settings:regionlanguage` on Windows only. macOS and
  Linux have no settings target (`spellInfo.addHint` is "none" or "packages",
  section 18.3.9), so the Shell refuses `ms-settings:` there, and it refuses
  every other target with an error.

#### 18.3.8 Window

- **One window.** The window position, size, and maximized state go to
  settings, and the Shell restores a position only when it is on a monitor
  that exists.
  - The Shell stores them on each move and resize, in logical pixels. A
    maximized window keeps its last normal bounds, and a minimized one changes
    nothing. At start, the saved bounds apply when the title strip meets a
    monitor that exists, or else the window opens centred.
    `shell-tauri/tests/placement.py` checks this on Windows.
  - A centred window opens in the work area of the primary monitor: the first
    window at 1100 x 760, and a saved size whose monitor is gone at no more than
    1600 x 1000. When that is larger than the work area, as on a small laptop
    screen or with a large display scale, the window is made smaller to fit it,
    with 16 logical pixels to spare across and down, so that its title bar and
    its bottom edge are on the screen. The spare pixels hold the window's thin
    visible border, which the toolkit does not count for a window without a
    system frame. A window that fits keeps its size, and saved bounds on a
    monitor that exists stay as the user left them.
- **The colour at the start.** The window shows as soon as it is built, and
  until the page draws, it has the background of the theme that the page will
  use instead of white. The page's themes are the one source of colours:
  `npm run themes` writes the background of each pair of mode and theme name to
  `web/src/theme-backgrounds.json`, the web build fails when that file no
  longer matches the themes, and the Shell reads the file when it is
  built (`zettelblock_core::theme_colours`). At the start the Shell resolves the
  theme as the page does, with the default theme for an unknown name, and for a
  theme that follows the system it takes the system's mode, which Windows keeps
  in the setting that tells apps to be light or dark, and macOS in the
  appearance of the user's defaults (`AppleInterfaceStyle`). It gives the colour to the
  window and to the web view's default background, and it gives the page a
  script that puts the theme on the root element before the page's first
  paint. The script always names the theme. It names the mode when the Shell
  knows it, and otherwise the page takes the system's preference as the web
  view reports it, so the page's first paint has the exact theme on every
  system. The web view runs that script again when the page reloads, with the
  theme of the window's start, and the page then shows that theme until the
  Shell sends the current one. On macOS the web view keeps its own background
  until the page draws. On Linux the desktop tells its mode only once a window
  exists, so for a theme that follows the system the window's own background
  is a guess: the mode of the last session, which the Shell keeps beside the
  saved window placement at each save, and light on a first start. A wrong
  guess shows only until the page draws, since the page takes the exact mode.
- **WebView2's first frame on a dark system.** Before the page's first paint,
  WebView2 draws a frame of its own in the window's colour scheme, above every
  child window of the app's window. In the dark scheme that frame is `#121212`
  over the whole window for up to about a quarter of a second, and in the light
  scheme it takes the window's background. So on Windows, with the system in
  dark mode, the window starts in the light scheme
  (`desktop::start_window_theme`), and at each `ready` of the page it takes the
  system's scheme again (`desktop::end_start_scheme`), which does nothing once
  the scheme is the system's. This makes the frame rare, but it does not remove
  it: with a dark theme it can still show for a short moment. While the window starts in the light scheme, it sends no theme
  event when the system's mode changes, and Windows draws the thin frame of the
  window and its system menu in the light style. So the Shell takes the system's
  mode from the system's setting at the start (`desktop::system_dark_at_start`,
  the same reading as the colour at the start), and reads it again at `ready`,
  so a change in those seconds is not lost.
- **A window without its web view.** When the main window cannot get its web
  view, there is no page to show an error in, so the Shell shows a system
  message box titled "Zettelblock" with one button (`start_failure`), in the
  app's language, and the app then ends with the exit code 101 and the cause in
  the log. It exits rather than aborts, so the system records no crash after a
  message the user has already confirmed. The text names the cause as far as
  the app can tell it. On Windows that is a missing WebView2 Runtime, which the
  app asks the runtime about before it builds the window (a release build of
  Tauri would show a box of its own in English while it builds the window), and
  a web view folder that a closing window of an earlier start still holds (the
  error code `0x800700AA`). Every other cause, on every system, gets a general
  text that says to start again. The window exists before its web view, and when WebView2
  cannot start its browser (for example, a web view folder that the user may not
  open), it waits about a minute before it fails. The window stays empty that
  long, and the Shell hides it before the message shows. Such a browser can also
  wait on for good after the app has ended, and hold the web view folder. So
  after the user's OK, and before the exit, the Shell ends the web view
  processes that this start began for its own folder (`stale_webview::end_own`),
  in the same way as the hang check of 18.3.4: all of them or none, browser
  processes first. A process counts only when it belongs to a web view of this
  start, which is younger than the app, so the web view of an earlier start, of
  another copy of the app or of another app is never ended. The app does not
  put itself into a Windows job object that ends its child processes with it,
  because that would also end the installer of an update, which the app starts
  just before it quits, and WebView2 at every normal quit. A page that loads
  slowly gets no message, since the hang check of 18.3.4 ends the processes of
  an earlier start that hang.
- **No message box of the frameworks.** On Windows, a release build of Tauri
  shows one message box of its own: an English text for a missing WebView2
  Runtime, while it builds the window. The app asks about the runtime first, by
  the rule Tauri uses, so it shows its own message and exits before that box
  can come. No other part of Tauri, of wry or of the plugins that the app uses
  shows a box or a text of its own on the app's paths. A release build turns
  the developer tools off, gives a refused call back to the page as an error,
  and refuses an update address that is not https, and the app's address is
  https. The updater asks for a password only to install a Linux package, which
  the app never installs itself. On Windows an update runs the app's own
  installer, with its English and German texts.
  `shell-tauri/tests/start_failure.py` counts every box of the process, so on a
  release build it fails when a second box shows.
- **UI Automation on Windows.** The window passes
  `--force-renderer-accessibility` to WebView2, after wry's default
  `--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection`, because a
  custom value replaces the defaults. WebView2 builds the UI Automation tree
  of the page only on demand and can drop it after idle. Without the flag, a
  dictation tool or a screen reader that reads the focused element once at a
  hotkey finds only a bare Pane of `msedgewebview2.exe` with no Text or Value
  pattern, and inserts nothing. With the flag the editor is an Edit
  (FrameworkId Chrome) with Value and Text patterns at the first read, named
  after the file (`aria-label` from the page). Focus needs nothing more,
  because wry moves it into the WebView on `WM_SETFOCUS`. The flag costs
  nothing measurable on typing, start, or memory, and at most about 20 ms on
  the merge of a 1 MB file.
- **Title bar on each system.** The web layer tab strip (tabs, cog, scroll
  arrows, and the leaf where the system shows an app icon) is the same on
  every system and is 40 px high. The strip is the title bar, so a drag on an
  empty part moves the window. Only the window controls and the frame details
  change.

  | | Windows | macOS | Linux (default) |
  |---|---|---|---|
  | Controls | HTML, right: minimize, maximize or restore, close | native traffic lights, left | HTML, side and buttons from the desktop settings (Ubuntu default: minimize, maximize and close on the right) |
  | Look of the controls | 46 x 40 px each, with Segoe Fluent Icons at 10 px (U+E921, U+E922, U+E923 restore, U+E8BB close). Hover and pressed use a shade of the strip colour, and close hover is `#C42B1C` with a white glyph. | system | GNOME: Yaru style (round buttons of 24 px, symbolic icons). KDE: Breeze style (plain icons, close hover red circle). Other desktops: a neutral style. Zettelblock's own drawings, no copied theme files. |
  | Leaf (app icon) at the left of the strip | shown by default, and the setting `showLogo` turns it off | never: macOS windows show no app icon in the title bar. The traffic lights come first, then the tabs. The "Show logo" setting is hidden. | follows the desktop style: off by default for Yaru (GNOME and Ubuntu header bars show no app icon), on by default for Breeze and the neutral style (KDE decorations show the app icon). The setting is shown. With "Use system title bar", the window manager decides, and the tab row has no leaf. |
  | Room on the left of the strip | none | about 80 px (`insetLeft`), 0 in full screen | none, or the width of the controls when they are on the left |
  | Double-click on the strip | maximize or restore | the system setting "Double-click a window's title bar to" (zoom, minimize, or nothing) | the desktop setting (GNOME `action-double-click-titlebar`, KDE `TitlebarDoubleClickCommand`), default maximize |
  | Right-click on the strip | the web menu of the title bar (section 19.2) | the web menu of the title bar (section 19.2) | the web menu of the title bar (section 19.2) |
  | Alt+Space | the system window menu, below the strip at the left (see below) | none | the window manager decides |
  | Window corners | rounded by Windows 11 (8 px) with the system shadow | system | 12 px top corners, drawn by the web layer on a transparent window. They are square when the window is maximized or tiled, or when the compositor has no transparency. |

- **Windows.** The window has `decorations: false`, and the strip has its
  solid palette colour.
  - **Alt+Space.** The webview keeps Alt+Space as a system key, so the
    window never gets it. The Shell watches the accelerator key event of the
    WebView2 controller (`window_menu::alt_space_opens_system_menu`) and opens
    the system menu when Alt goes up, with the TrackPopupMenu path of
    `showMenu`. Another key before that cancels it. Tests never press real
    keys, because such keys reach the window in front, so no automated test
    covers Alt+Space. A tool that takes Alt+Space for the whole system (for
    example a launcher) gets the key first, and then no menu opens.
  - **No Mica.** Mica needs a transparent window and a transparent tab strip,
    which collides with the colour themes, so the window does not use it.
- **Snap layouts (Windows 11).** The maximize button is HTML, so Windows does
  not show the snap layout flyout for it, because the WebView2 child window
  gets the hit test and not the main window. The Shell module
  `snap_overlay` puts a small native child window exactly over the HTML
  button. The child window never paints, so the page shows through it, and it
  answers `WM_NCHITTEST` with `HTMAXBUTTON`.
  - The child window gets the mouse in that area, so the page does not. The
    Shell does the click (maximize or restore) and tells the page the mouse
    state.
  - Page to Shell: `captionRect { button: "maximize", rect: { x, y,
    width, height } | null }` in CSS pixels of the page. The page sends it
    when the button appears, moves, changes size, or goes away, and `null`
    removes the child window.
  - Shell to page: `captionHover { button: "maximize", hover, pressed }`.
    The page shows its hover and pressed look from this message, because CSS
    `:hover` and the click of the button do not fire under the child window.
  - Without `captionRect` there is no child window, so the button works as a
    plain HTML button, without the flyout. The Shell removes the child window
    when the page loads again, and places it again when the display scale
    changes.
  - The `title` tooltip of the button does not show under the child window.
  - On Windows 11 the flyout shows on hover, a click maximizes and restores,
    the border still resizes, and the minimize button stays with the page.
    Win+Z also opens snap layouts.
- **macOS.** The window has `titleBarStyle: "Overlay"` and
  `hiddenTitle: true`, so the native traffic lights sit on the tab strip.
  `trafficLightPosition` puts the close button at x 16 px and centres the
  buttons in the 40 px strip. The web layer leaves the room `insetLeft` free,
  and macOS has no HTML controls. `NSWindowWillExitFullScreenNotification`
  restores that room before the native exit animation returns the controls.
  The next completed full-screen entry releases it. The page uses the reported
  inset even while the full-screen flag still describes the transition.
- **Linux (default): Zettelblock's own title bar that follows the desktop.**
  - The window has `decorations: false`. The web layer draws the controls in
    the style of the desktop (`XDG_CURRENT_DESKTOP`: GNOME and Ubuntu give
    Yaru, KDE gives Breeze, others give the neutral style).
  - The Shell reads the desktop settings and follows changes live:
    - Button side and order: GNOME `org.gnome.desktop.wm.preferences
      button-layout` (through the XDG Desktop Portal Settings, else
      GSettings), and KDE `ButtonsOnLeft` and `ButtonsOnRight` in `kwinrc`.
    - Light or dark: the portal key `org.freedesktop.appearance
      color-scheme`, which is the source of Zettelblock's "System" mode on
      Linux.
    - Accent colour: the portal key `org.freedesktop.appearance
      accent-color`, where the desktop offers it (GNOME 47 and later, KDE
      Plasma 6). The title bar controls use it.
    - The double-click action of the title bar.
  - Native behaviour: a drag starts a window move (`start_dragging`, which
    works on Wayland and X11), and `showMenu` opens the window menu of the
    window manager (`gdk_window_show_window_menu`). The window edges resize
    the window (tao edge resize, else `start_resize_dragging` from 6 px edge
    zones in the web layer). The window manager takes the pointer for the move
    or the resize, so the button release never reaches the web view, and
    WebKitGTK would still count the button as pressed and fire no
    `pointerdown` for the next press. So right after it starts the move or
    the resize, the Shell gives the web view a button release at the
    pointer's place itself (`press_release`). The event stays in the
    process, and the move or the resize goes on as it is. The Shell reports maximized, tiled, and full
    screen states, so the web layer squares the corners.
  - The Shell modules `desktop` (app) and `desktop` (core, the parsers with
    unit tests) do this:
    - KDE: `kwinrc` gives the side, the order, and the double-click. KDE sends
      no signal for `kwinrc`, so the Shell checks the file time every 2 s.
    - Other desktops: the portal keys first, then the GTK settings
      `gtk-decoration-layout` and `gtk-titlebar-double-click`. The portal
      signal `SettingChanged` and the GTK settings signals apply changes live.
    - The accent colour comes from the portal, and `tiled` comes from the GDK
      window state (the four tiled edges).
    - The contract has one side. When the desktop puts buttons on both sides,
      the side with the close button wins, and the other buttons go to its
      outer end.
    - `showMenu` builds the GDK button event for
      `gdk_window_show_window_menu`. The page sends it only for the
      double-click setting `menu`, and a right-click on the empty title bar
      shows the web menu of section 19.2 on every system.
- **Linux setting "Use system title bar"** (off by default, Linux only). The
  window manager draws its native title bar (`set_decorations(true)`, and on
  Wayland GTK draws it in the GTK theme). The web layer tab strip moves to its
  own row directly below it, with no controls and no `insetLeft`. The
  settings key is `systemTitleBar` (bool), in `getSettings`,
  `updateSettings`, and the MCP schema (section 19.4).
  - The window starts with the decorations of the window manager when the
    setting is on, and `updateSettings` switches them live
    (`set_decorations`), and `windowState` and the page row follow.
- **Webview settings.** Developer tools exist only in debug builds, swipe
  navigation is off, and the browser zoom keys and pinch zoom are off. On
  Windows the browser's own accelerator keys and its autofill are off too. The
  page owns its keys, so Find, zoom and every shortcut come from the keymap,
  while a browser key that the page does not take would act on the app's one
  page: Ctrl+R and F5 would reload it, Ctrl+P would print it, and Back and
  Forward would navigate. The keys for editing and moving stay, and so does the
  accelerator key event of the webview that Alt+Space uses. Tauri has no
  builder option for the accelerator keys, so the Shell sets them on the
  WebView2 settings after the window is built and logs the value it reads back.
  So F5 and Ctrl+R do nothing by design: the app has no reload key, because the
  Shell keeps the documents and a reload of the page only shows them again.
  Autofill would keep what the user types in the Find box. The web view stays
  at 100 %, because the Shell sends the zoom setting in the "settings" message
  and the page scales only the document content (section 11.3). Positions that
  the page gives in CSS pixels (the window menu, the snap overlay) need only
  the display scale.
- **Starts from inside a package.** An agent in a packaged app (MSIX, for
  example the Claude desktop app) runs zblock in that package's container,
  where Windows redirects AppData (and HKCU) into the package. A child process
  inherits that, so the app would read and write a copy of its settings.
  `zettelblock_core::package::in_package` finds this case: a package identity,
  or, when the packaged app starts zblock without a package identity, a marker
  file in `%APPDATA%` that shows up in a package's `LocalCache\Roaming`. Then
  zblock starts the app through the desktop shell
  (`IShellDispatch2.ShellExecute` of the running Explorer), so the app runs as
  the user, outside the package. The instance goes with `--instance=<name>`,
  because the shell does not pass the environment. As a second lock, an app
  that still starts inside a package starts itself again the same way
  (`--relaunched`, file arguments as full paths) and ends. It does not do this
  with `ZETTELBLOCK_INSTANCE` in the environment, which the test suites set.
  `shell-tauri/tests/package_start.py` checks both paths from inside a package.
  The installer itself must start from Explorer.
- **UI language (section 20).** `zettelblock_core::i18n` builds in
  `publishing/copy/i18n/en.json` and `de.json` and uses the `native.*` keys.
  The language comes from the setting `language` and the first system
  language (`locale` in `host`, from the spell module). The macOS menu bar,
  the native message boxes, the folder dialog title, the Linux spell language
  names, and the file type names (at `--register`, in the system language)
  use it. The Shell functions keep their English errors, because agents read
  them (section 20.3). An error that the page or a Shell dialog shows carries
  its catalogue key, and `i18n::localize_error` gives the text of that key in the
  UI language (section 20.3). A language change builds the menu bar again,
  and `shell-tauri/tests/language.py` checks both languages. The NSIS
  installer has English and German and takes the system language. Its own
  options page uses LangStrings with the texts of the `native.installer.*`
  keys, and the test `install::tests::installer_strings_match_the_catalog`
  keeps them equal.
- **Context menus.** The web layer draws its own menu (Cut, Copy, Paste, and
  the spelling items of section 16.4) on all three systems, because the native
  menus differ too much (WKWebView adds Look Up, Translate, Speech).
- **Clipboard read.** WKWebView shows a system "Paste" button for
  `navigator.clipboard.readText`, and WebView2 asks for a permission, so the
  Shell reads the clipboard for the web layer (`clipboardRead` in section
  18.4). It reads the text with `tauri-plugin-clipboard-manager` and the HTML
  with `arboard`, the crate below that plugin, because the plugin reads only
  text. The HTML is the copied fragment on all three systems. On Windows the
  Shell cuts it from the "HTML Format" block by the offsets, or by the
  StartFragment and EndFragment comments. HTML above 8 MiB gives `html: null`.
  Clipboard write stays in the page.
- **Dialogs.** Open, Save As, and the folder picker are native
  (`tauri-plugin-dialog`: common dialogs on Windows, `NSOpenPanel` on macOS,
  GTK or the XDG portal on Linux). Questions and messages are web dialogs.
- **Drag and drop.** The Tauri drag-drop event gives file paths on all three
  systems, and the Shell opens them (section 17.7).
- **Theme of the system.** Windows and macOS use the Tauri theme events.
  Linux uses the XDG Desktop Portal setting `org.freedesktop.appearance
  color-scheme` over D-Bus, with the GTK theme as fallback: 1 (prefer dark)
  and 2 (prefer light) decide the "System" theme, the portal signal
  `SettingChanged` applies a change live, and 0 (no preference) leaves it to
  the GTK theme.
- **macOS menu bar.** The app menu (About, Settings with Cmd+Comma, Hide,
  Quit), File, Edit (Undo, Redo, Cut, Copy, Paste, Select All), Format (the 17
  format actions of section 5.2 in the three groups of section 19.6), View
  (zoom, full screen), and Window. WKWebView ignores Cmd+C and Cmd+V when the
  Edit menu does not have these items. Each item calls the same Shell action as
  its shortcut, and the Shell makes the menu again when the keymap changes, so
  the menu shows the chords of the user.
  - The Shell module `menu_bar` builds it. File has New Tab, Open, Save, Save
    As, Reopen Closed Tab, and Close Tab. Edit adds Find (Cmd+F) and Find and
    Replace (Cmd+Option+F, because Cmd+H hides the app). View adds the three
    text column items (full width: Cmd+Option+W), and also "Show or hide line
    numbers" and "Show or hide the word count", with the labels of Settings,
    Shortcuts and no default chord, which the page runs as `command`. Window
    adds Next Tab and Previous Tab and is the macOS Window menu. Quit takes
    the normal exit flow (Cmd+Q, the Dock, a logout).
  - The menu takes its chords before the page, so the editor actions (find,
    the column width) reach the page as `command` with the action name, and
    the page handles these commands.
  - The debug hook `menuCheck` builds the whole menu without showing it. On
    Windows every menu builds and every accelerator parses, and both Mac
    targets pass `cargo check`.
  - Files from Finder, "Open With", and the Dock come as Apple Events (Tauri
    `RunEvent::Opened`). At a start from Finder, the empty untitled tab of the
    start goes away, and a click on the Dock icon shows the window.
  - The theme events of macOS use the same Tauri `ThemeChanged` path as
    Windows.
- **Keymap on macOS (section 13.2).** A modifier `cmd` stands for the Command
  key (`metaKey`), and the order is `ctrl`, `cmd`, `alt`, `shift`. On macOS the
  defaults use `cmd` where Windows and Linux use `ctrl` (Cmd+N, Cmd+S,
  Cmd+Option+Left for a narrower column), while Ctrl+Tab and Ctrl+Shift+Tab
  stay. Option with a letter gives a special character in `KeyboardEvent.key`
  (Option+F gives "ƒ"), so the recorder uses `KeyboardEvent.code` for letters
  and digits when Option is down.
  - The Rust keymap follows these rules on macOS (`cmd` as its own modifier,
    the `cmd` defaults, Cmd+1 to Cmd+9 for the tabs). A stored chord stays as
    the user set it, and the unit tests check the rules of both platforms on
    every system.
- **Tests without the focus.** A test run on a computer where a person keeps
  working must not take the keyboard focus, or the person's typing goes into
  a test document. With `ZETTELBLOCK_NO_FOCUS=1` the window opens without the
  focus, and a bring to front does nothing (an open with focus, a second
  start, a drop). A change of the window state that can move the foreground
  window on Windows (show, activate, maximize, restore, minimize, and the
  menu, move, and resize of the page) does not run either, and the call
  answers that it was not done under this setting, so a test can tell it from
  a change that happened. `window show` on a window that is visible already
  is done. No native dialog shows either (a message or a question before the
  page is ready, the open, save, and folder dialogs): each writes its title and
  text to the log and answers as Cancel, which keeps the user's text. The
  window is also built not focusable, so it does not become active on a click
  or when another window closes (Windows `WS_EX_NOACTIVATE`, which also leaves
  it without a taskbar button), and it never becomes the key window on macOS.
  On Windows a program's own call can still activate such a window, and Windows
  lets a newly started process take the foreground in some cases, for example
  when no window has it. So a debug build watches the foreground with a guard
  (`focus_guard`). The window is visible from the moment it is built, while the
  web view may still take seconds to start, so the guard is armed before the
  window exists: a hook on the foreground sees a window of this process take it
  and gives it back at once to the last window of another process. After the
  window is built, the guard also hooks its `WM_ACTIVATE`. A window that
  existed before the guard was armed is recorded as late, and that fails the
  run like a guard that could not hook. The guard gives a take back, it does not
  prevent one. The take lasts until the thread of the window handles the
  event, which took about 130 ms in a forced take during a start, when that
  thread is busy, and a key pressed in that time reaches the test window. When
  the window that had the foreground is the desktop itself, Windows refuses to
  give it back. Then the guard minimizes its window without activating any
  other, so Windows moves the foreground on, restores it without activating it,
  and records whether the foreground left. A maximized window comes back in its
  normal size, since Windows cannot maximize a window without activating it,
  and the record says so. When the window owns the foreground in `WM_ACTIVATE`, the hook gives
  it back once to the window that had it, and records a take with the time and
  a backtrace. A call of this process
  activates the window inside that call, so the backtrace names the caller. An
  activation that leaves the foreground where it is gets a note instead: a
  `SetForegroundWindow` that Windows refuses still makes the window the active
  window of its own thread, and takes nothing. Windows refuses such a call from
  a program in the background unless an exception applies (the caller received
  the last input, the foreground process started it or allowed it, or the
  foreground lock time passed without input), so the hand-back only runs where
  one does. A stop through the debug hook `quit` sends the window no message and
  runs the same quit as a close request, and the test kit stops the app that
  way. The kit also starts the app with `SW_SHOWNOACTIVATE` as the show state
  of its first window, and stops a test whose debug window can be activated.
  The records go to the log and to the file that `ZB_FOCUS_TAKES` names, where
  each app's guard also marks itself armed with its process id and the name of
  its desktop. The kit waits for that mark at a start and stops the test when no
  mark comes, or when the guard was late or could not hook.
  The guard is the second line. The first is a desktop of its own: on Windows
  `foreground_check.py` starts the test command on the desktop `zb-tests`
  (`shell-tauri/tests/desktop.py`), and every process the command starts, the
  app, its web view, `zblock` and `dotnet`, inherits it. Windows gives the
  foreground only to windows of the desktop the person sees, so a window there
  can never take the person's focus or get the person's keys, while it still
  draws, animates and can be captured with `PrintWindow`. The kit refuses to
  start an app on the person's desktop, and `foreground_check.py` fails a run
  whose app marks itself on it. Only a run with `ZB_TEST_FOCUS=1` uses the
  person's desktop, because those tests move their window and send real keys.
  `shell-tauri/tests/foreground_check.py` runs a test script and
  samples the foreground window for the whole run, and it fails when the app
  under test owned it at any time or recorded a take. For each change of the
  foreground window it also prints the process that started that window's
  program. It works
  only where the debug hooks do, in a debug build that runs a named instance,
  so it never reaches the user's own instance or a release build. `zblock`
  passes its environment to an app that it starts, so the setting reaches that
  app too.

#### 18.3.9 Spell check (section 16)

The messages of section 16.3 and the rules of section 16.2 apply on every
system: a word is an error only when every chosen language reports it, the
personal word list and the ignore list apply, and Zettelblock never writes to
the user dictionary of the system. The checks run on one worker thread
(`SpellService` in `shell-tauri/app/src/spell.rs`), so the main thread never
waits.

- **Windows.** `ISpellCheckerFactory` and `ISpellChecker` through the
  `windows` crate. "Add languages" opens `ms-settings:regionlanguage`
  (`addHint: { kind: "settings", target: "ms-settings:regionlanguage" }`).
- **macOS.** `NSSpellChecker` through `objc2-app-kit`. For each language,
  `checkSpellingOfString:startingAt:language:wrap:inSpellDocumentWithTag:wordCount:`
  runs in a loop over the chunk with an explicit language and no automatic
  language detection,
  `guessesForWordRange:inString:language:inSpellDocumentWithTag:` gives the
  suggestions, and `availableLanguages` gives the supported list. macOS uses
  tags such as `de_DE`, which the Shell converts to BCP-47 (`de-DE`). The
  default languages are the preferred languages of the user that the checker
  supports. The calls run on the spell thread like the Windows checker, because
  objc2 does not mark the class as main thread only. macOS includes most
  dictionaries, so the dialog shows no settings link (`addHint: { kind: "none"
  }`).
- **Linux.** The crate `spellbook` (Hunspell format, pure Rust) reads the
  Hunspell dictionaries of the system from these folders, in order:
  `$DICPATH`, `~/.local/share/hunspell`, `/usr/share/hunspell`, and
  `/usr/share/myspell/dicts`. It needs no C library, so the AppImage works
  like the `.deb`. Word boundaries follow Unicode UAX #29 with apostrophes
  inside words, and the offsets go back as UTF-16. The default languages
  are the languages in `$LANGUAGE`, `$LC_ALL`, `$LC_MESSAGES`, and `$LANG`
  that have a dictionary, else en-US. The language dialog names the package
  to install (`hunspell-de-de` on Debian and Ubuntu, `hunspell-de` on
  Fedora), for example
  `addHint: { kind: "packages", target: "hunspell-de-de" }`, and the Shell
  reads `/etc/os-release` to pick the package name.
  - Zettelblock does not use Enchant, because it is a C library with
    providers that differ for each distribution, and the AppImage would then
    have to bundle it.
- The web dialog of section 16.1 gets the supported languages from `spellInfo`
  (section 18.4).

### 18.4 Messages: transport and window UI

**Transport.** The messages of section 6 keep their form, and only their
transport is specific to Tauri.

- Web to Shell: `invoke("editor_message", { message })`, one Tauri command
  for all messages.
- Shell to web: at start, the web layer calls
  `invoke("editor_connect", { channel })` with a Tauri `Channel`, and the
  Shell sends each message as one channel message. The channel preserves
  message order and needs no event permission in the page.
  `ready` keeps its meaning, so the Shell queues messages until
  `ready`. After a reload, the web layer calls `editor_connect` again and
  the Shell sends the full state again. `editor_connect` runs on the main
  thread and `editor_message` on a worker, so a `ready` can arrive before
  its `editor_connect`, and the Shell would then send the state into the
  channel of the old page and leave the reloaded page blank. For this
  reason the page holds its messages until `editor_connect` resolves, and
  the Shell also holds a `ready` that comes before a connect: the connect
  then completes it, and the old channel gets nothing. The reload reads the
  files of the tabs without the state lock, so a slow cloud folder cannot
  freeze the window.
- `web/src/bridge.ts` picks the transport: Tauri when `isTauri()` from
  `@tauri-apps/api/core` is true, WebView2 when `window.chrome.webview`
  exists (the test page fakes this transport), else the harness. It checks
  `isTauri()` first, because WebView2 defines `chrome.webview` also inside
  Tauri.
- **Capabilities.** The page calls two app commands, `editor_connect` and
  `editor_message`, and its capability
  (`shell-tauri/app/capabilities/main.json`) adds only
  `core:window:allow-start-dragging` and
  `core:window:allow-internal-toggle-maximize`. Other window moves and
  resizes go through `windowCommand`. No file system or shell plugin is
  open to the page, so all file access goes through the Shell.

Section 19.4 defines the window UI messages, their fields and the tab-order contract.
Section 18.3 describes the native window implementation, and section 18.8 describes updates.

### 18.5 `zblock mcp` and the `zblock` command line

The CLI and the MCP server are Rust, in the same Cargo workspace as the app.
The app and the CLI then share one protocol crate for the names, the paths, and
the user checks. Each system gets one binary that needs no runtime, and the
Unix domain socket of section 18.3.5 with its check of the folder owner works
natively. `tests/e2e.py` acts as an MCP client of `zblock mcp` and tests the
whole path from the client to the editor.

- The crate `zblock` (`shell-tauri/crates/zblock`) holds the CLI and the
  MCP server (JSON-RPC 2.0, one message per line, logs to stderr). It has
  `--json`, `connect`, and `mcp` with 22 tools, and the skill code is in
  `zettelblock_core::skills`, which it shares with the app. `tests/e2e.py`
  and `tests/shell.cs` test the app and `zblock` together.
- **One link to the app.** `AppLink` (`link.rs`) holds one operation for each
  control call: it names the method and the editor operation by their
  `zettelblock_core::protocol` names and builds the request. The CLI
  (`main.rs`) and the MCP server (`mcp.rs`) each read their own input (words
  and options, or the arguments of a tool) and call these operations, and
  neither builds a request itself. The values that both read have one check
  in `zettelblock_core`: the window actions (`protocol::WindowAction`), a
  place in the text from line and column 1 (`protocol::TextPlace`), the place
  of an insert (`protocol::InsertAt`), and the narrowest text column
  (`settings::MIN_CONTENT_WIDTH`). Their error texts differ on purpose: the
  CLI names its words and options, and the MCP server names the arguments of
  its tools, so each speaks the language of its caller.
- **Error codes.** `zblock` passes on the code of an app's error (section 7),
  and its own checks of a kind carry one too: `noSuchTab` when no tab is open
  or none shows the path, and `fileNotFound` for a path whose file does not
  exist. The MCP tool result of such an error adds `structuredContent`
  `{"error": {"code", "message"}}`, and with `--json` the CLI prints the same
  object on stdout. The text goes to stderr as for every error, and the exit
  code is 3 for `permissionDenied` and 1 for every other error. An error
  without a code has its text only. `zblock` keeps the code of the last call
  on the calling thread and clears it before each call, so a code never
  belongs to an earlier call.
- **Binaries.** Each system has a console binary `zblock`: Windows `zblock.exe`
  next to `Zettelblock.exe`, macOS `Zettelblock.app/Contents/MacOS/zblock` next
  to `Zettelblock.app/Contents/MacOS/Zettelblock`, and Linux `/usr/bin/zblock`
  next to `/usr/bin/zettelblock`. On macOS, `zblock` is not on the PATH, so the
  user links it once: `sudo mkdir -p /usr/local/bin && sudo ln -sf
  /Applications/Zettelblock.app/Contents/MacOS/zblock /usr/local/bin/zblock`.
- **Bundles.** `shell-tauri/scripts/stage-zblock.sh` puts the binary at
  `app/binaries/zblock-<target triple>` (a universal file for macOS), and
  the bundle builds add Tauri's `externalBin` through `--config`
  (`app/tauri.bundle.conf.json`). `npm run bundle` in `shell-tauri/` does
  both steps and needs `bash` (Git Bash on Windows). The NSIS install puts
  `zblock.exe` next to `Zettelblock.exe`, the `.deb` and `.rpm` have
  `/usr/bin/zblock`, and the portable zip has `zblock.exe`.
- **AppImage.** An AppImage has one entry point, so inside an AppImage the
  app binary also accepts the CLI verbs. When the first argument is a
  `zblock` command (`zettelblock_core::cli::COMMANDS`, checked against the
  help text), the app passes the call to the `zblock` next to it with
  `exec`, so `Zettelblock-x86_64.AppImage open notes.md` works like
  `zblock open notes.md`, and `Zettelblock-x86_64.AppImage mcp` works on
  stdio. `exec` keeps the process, so the AppImage mount stays while
  `zblock` runs.
- **Start the app when needed.** `zblock` starts the program next to it:
  `Zettelblock.exe` on Windows, `Zettelblock` in
  `Zettelblock.app/Contents/MacOS` on macOS, and `zettelblock` on Linux.
  Inside an AppImage it starts the app through `$APPIMAGE`, because its own
  mount ends with it. Then the CLI waits up to 10 s for the control
  channel. `ZETTELBLOCK_APP_DIR` overrides the app folder. The app runs in
  its own process group, so it keeps running after `zblock` ends.
- The MCP server instructions name no operating system.
- **`zblock connect`** (section 8.1) installs the agent skill, with the same
  folders and the marker rule, and OpenCode gets its own copy. No verb
  registers MCP. The Windows installer offers "Connect the coding agents
  that are found" as a check box, off by default, which runs
  `--register --agents` and installs the skill for each agent it finds, as
  `zblock connect --all` does.

### 18.6 File associations

Tauri `bundle.fileAssociations` lists every extension of section 17.2 on Linux
and macOS. Windows does not use it, because the Tauri NSIS template sets
the default ProgID of each extension, while Zettelblock only adds itself to
"Open with".

- **Windows.** The per-user installer runs `--register` after the install
  and `--unregister` before the uninstall (`app/installer/installer.nsi`).
  The Shell module `file_assoc` writes the ProgIDs and `OpenWithProgids`
  under `HKCU\Software\Classes`, with fixed ProgIDs (`Zettelblock.Markdown`,
  `.Text`, `.Data`, `.Csv`), so a new install takes over the entries of an
  earlier one. Windows lets only the
  user pick the default app. The portable zip keeps `--register` and
  `--unregister`.
  - With `ZETTELBLOCK_INSTANCE` set, the entries go to
    `HKCU\Software\Zettelblock-test-<instance>\Classes`, so a test never
    changes the entries of an installed Zettelblock.
- **Windows right-click entry.** "Open in Zettelblock" for the supported
  file types (section 17.2) is a classic shell verb under
  `HKCU\Software\Classes\SystemFileAssociations\<ext>\shell\Zettelblock.Open`,
  which Windows 11 shows under "Show more options". The installer option is
  on by default (section 18.7).
  - A top-level entry in the Windows 11 right-click menu needs an
    `IExplorerCommand` handler and a signed sparse package that gives
    Zettelblock a package identity, and the release does not build that
    package.
  - There is no "Open folder in Zettelblock" entry, because Zettelblock
    opens files, not folders.
- **Single instance and focus.** A second start gives its files to the
  running app over the control channel and exits.
  - Windows: Windows gives the front window only to the process of the
    user action, so the second start first calls `AllowSetForegroundWindow`
    with the process id of the pipe server. A minimized window then comes
    back to the front and opens the file.
  - Linux: the second start passes its activation token
    (`XDG_ACTIVATION_TOKEN` on Wayland, `DESKTOP_STARTUP_ID` on X11) in
    `window { action: "activate", startupId }`, and the running app gives it
    to GTK (`gtk_window_set_startup_id`, then `present`).
- **macOS.** `CFBundleDocumentTypes` with the system UTIs
  `net.daringfireball.markdown`, `public.plain-text`, `public.log`,
  `public.json`, `public.yaml`, `public.xml`,
  `public.comma-separated-values-text`, and
  `public.tab-separated-values-text`, plus imported UTIs for `.toml`,
  `.ini`, `.jsonc`, and `.mdx`. With role Editor and rank Alternate,
  Zettelblock shows in "Open With" and does not take over a type, and the
  user sets the default in Get Info.
  - `app/tauri.macos.conf.json` lists the ten types, and `app/Info.plist`
    (merged into the bundle) imports the Markdown type with its extensions and
    text/markdown MIME type. It also declares the imported types
    `app.zettelblock.toml`, `.ini`, `.jsonc`, and `.mdx`. The Tauri build
    script reads both in the cargo check of the Mac targets.
- **Linux.** A `.desktop` file with `Exec=zettelblock %F` and the MIME types
  `text/markdown`, `text/x-markdown`, `text/plain`, `text/x-log`,
  `application/json`, `application/yaml`, `application/x-yaml`,
  `application/toml`, `application/xml`, `text/xml`, `text/csv`, and
  `text/tab-separated-values`. The `.deb` and `.rpm` install it, and for the
  AppImage the app offers "Add to the applications menu".
  - The page asks through `shellCall appMenu { action: "status" | "add" |
    "remove" }`. `status` gives `{ available, added, path }`, where
    `available` is true only in an AppImage (the runtime sets `APPIMAGE`).
    `add` writes `$XDG_DATA_HOME/applications/app.zettelblock.desktop`
    (`Exec` with the AppImage path and the MIME types above) and the 256 px
    icon in the hicolor theme, and `remove` deletes both, only when
    Zettelblock wrote them.
  - At start, an own entry with an old AppImage path gets the new path.
    The page sends no paths. The page shows the group "Applications menu"
    in Settings, Files, only when `status` says `available`, with Add or
    Remove, and an error of the Shell shows under the row.

### 18.7 Installers

| system | formats | notes |
|--------|---------|-------|
| Windows x64 | NSIS installer for the current user (no admin), portable zip | Folder `%LOCALAPPDATA%\Programs\Zettelblock`. Start menu entry, and the install options below (desktop shortcut, "Open with", right-click entry, user PATH, agents). Windows 11 includes WebView2, and on older systems the installer gets the WebView2 bootstrapper. There is no MSI. |
| macOS | `.dmg` with a universal `.app` (Apple silicon and Intel) | macOS 13 or later. The app has an ad-hoc signature and no notarization, so the first start needs one step of the user (section 18.8). `zblock` is inside the bundle and is not on the PATH, so the user links it once (section 18.5 has the command). Finder "Open With" comes from the file types of the bundle (section 18.6). A `.dmg` cannot add a Dock icon or a desktop icon, and Zettelblock does not try. |
| Linux x64 | `.deb`, `.rpm` | Built on Ubuntu 22.04 (glibc 2.35). The packages need `libwebkit2gtk-4.1` and recommend Hunspell dictionaries. They install the `.desktop` file (the applications menu and "Open With" in the file managers). There is no desktop or dock icon, because the desktop environment owns those. |

**Windows install options.** The NSIS installer shows one page of check
boxes:

| option | default | what it adds |
|---|---|---|
| Desktop shortcut | on | `Zettelblock.lnk` on the desktop of the user |
| "Open with" for the supported file types | on | the ProgIds and `OpenWithProgids` of section 18.6 |
| "Open in Zettelblock" in the right-click menu | on | the classic verb (section 18.6), which Windows 11 shows under "Show more options" |
| Add zblock to the PATH | on | the install folder in the user PATH (`HKCU\Environment`), with a `WM_SETTINGCHANGE` broadcast |
| "Connect the coding agents that are found (Claude Code, Codex, OpenCode)" | off | the skill for the agents that are found (`zblock connect --all`, section 8.1) |

- The Start menu entry is always on (no option).
- The Windows 11 top-level right-click entry needs a signed sparse package,
  which the release does not build, so the option adds only the classic
  verb.
- The program does the work, not NSIS. `Zettelblock.exe --register` takes
  one switch for each option (`--desktop-shortcut`, `--open-with`,
  `--context-menu`, `--path`, `--agents`), and the installer passes the
  checked ones. The portable zip offers the same options through
  `Zettelblock.exe --register` with the same switches, and `--register`
  with no switch means `--open-with`.
- The installer itself makes the desktop shortcut with the Tauri code and
  the app id for the taskbar, and the program adds the other four options.
  The portable zip uses `--desktop-shortcut` of the program.
- The program writes a list of what it added
  (`%LOCALAPPDATA%\Programs\Zettelblock\installed.json`). The uninstaller
  runs `--unregister`, which removes everything on that list (the agent
  skill files only when Zettelblock wrote them, section 8.1). Without a list it
  removes "Open with" and the right-click entry, which it finds by name.
- An update keeps the choices of the first install, because the updater
  runs no installer page.
- Test instances (`ZETTELBLOCK_INSTANCE`) write only to test places: the
  test registry root `HKCU\Software\Zettelblock-test-<instance>` (also for
  the PATH value), `Zettelblock (<instance>).lnk`, and
  `installed-<instance>.json`, so a test never changes the real user PATH
  or the real "Open with" entries.
- Tauri's NSIS hooks cannot add a page, so the installer uses its own copy
  of the Tauri NSIS template, `shell-tauri/app/installer/installer.nsi`
  (from tauri-bundler 2.10.2, with the changes marked "Zettelblock:"). It
  installs to `%LOCALAPPDATA%\Programs\Zettelblock`, shows the options page
  after the folder page, and skips the page and `--register` in an update
  (`/UPDATE`). A silent install takes the defaults, `/NS` turns the
  shortcut off, and `/NOOPTIONS` gives a silent install that adds nothing
  outside its folder.
- The release workflow `.github/workflows/release.yml` starts by hand only and
  builds the three systems, with the signing steps of section 18.8. The script
  `shell-tauri/scripts/release-names.sh` gives the fixed names below.
- The macOS job enables Finder customization in the DMG bundler. The package
  check, in a job of its own on the uploaded files, rejects an image without
  Finder layout metadata, its background or its Applications link, and it
  checks the Markdown type declaration of the app in the update file.
- The installer puts the Rust `zblock.exe` in the install folder, so the
  PATH option gives the `zblock` command (section 18.5).
- **Programs in use.** Before it copies the files, the installer uses the
  Restart Manager to close the programs that hold them: `Zettelblock.exe`, and
  `zblock.exe`, which a coding agent can keep running as `zblock mcp`.
- **Installer art.** The NSIS template shows one image per page and
  repeats none: the side images of Welcome and Finish, and a header each
  for the reinstall, folder, options, and progress pages and the two
  uninstaller pages (`shell-tauri/app/installer/nsis`). The config names
  the welcome side image and the folder header, and the template finds the
  others next to them. It extracts the 1x set, or the 2x set at 120 DPI or
  more, and loads each image when its page shows. The page colour is
  `FAFBF9`, and the bottom line shows the product name. The installer and
  the uninstaller show the app icon (`icons/icon.ico`). The `.dmg` gets the
  background `shell-tauri/app/installer/dmg/dmg-background.png` with the
  default icon positions, and macOS gets its own icon
  (`shell-tauri/app/installer/macos/icon.icns`, on Apple's grid). All of
  the art and its SVG sources (`shell-tauri/app/installer/sources`) are in
  `shell-tauri/app/installer/`, so everything that belongs together is in
  one place.

**Release file names.** Each release file is at
`https://download.zettelblock.app/<name>`, in the R2 bucket of section 18.8,
which has this second custom domain. The release workflow renames the Tauri
outputs to fixed names, so the address of a file stays the same from release
to release:

| file | content |
|------|---------|
| `Zettelblock-Setup-x64.exe` | Windows NSIS installer |
| `Zettelblock-universal.dmg` | macOS, Apple silicon and Intel |
| `zettelblock_amd64.deb` | Linux `.deb`, built on Ubuntu 22.04 |
| `zettelblock-x86_64.rpm` | Linux `.rpm`, built on Ubuntu 22.04 |
| `Zettelblock-x64.zip` | portable Windows zip, with `Zettelblock.exe`, `zblock.exe` and the licence files |
| `Zettelblock-universal.app.tar.gz` | the Mac update file (section 18.8) |
| `Zettelblock-Setup-x64.exe.sig`, `Zettelblock-universal.app.tar.gz.sig`, `zettelblock_amd64.deb.sig`, `zettelblock-x86_64.rpm.sig`, `latest.json` | updater files from the offline signing (section 18.8) |
| `SHA256SUMS.txt` | the checksums of the files of the build |

The Linux release files are the `.deb` and the `.rpm`. The app code also
supports an AppImage (its single entry point in section 18.5, its applications
menu entry in section 18.6, and its updates in section 18.8), but the release
does not build one.

`latest.json` points to the files of its own version
(`https://update.zettelblock.app/files/<version>/<name>`), not to a "latest"
address, so an update always gets the files that the signatures belong to.

- **No Flatpak and no Snap.** The release builds neither. Zettelblock
  watches files next to the open file and finds wikilink targets in
  folders, so a Flatpak needs `--filesystem=home`.
  The sandbox also hides the Hunspell dictionaries of the system.

### 18.8 Signing, notarization, and updates

- **Windows.** The Windows files of a release are signed with Azure
  Artifact Signing outside CI. A build that you make yourself is not signed.
  - Tauri `bundle.windows.signCommand` signs each file during the build: the
    programs, its own list of NSIS plugins, the uninstaller (through
    `!uninstfinalize`), and the setup. Tauri must sign the program inside the
    installer during the build, so a tool that signs only finished files
    does not fit.
  - The installer also uses NSIS plugins that are not on Tauri's list, such
    as `nsExec.dll` and `LangDLL.dll`. The signed build keeps Tauri's NSIS
    tools in the target folder (`bundle.useLocalToolsDir`) and signs every
    plugin there before the build. Tauri's
    own `nsis_tauri_utils.dll` stays as it is: Tauri checks it by its hash
    and signs its copy itself.
  - Tauri signs the program that it packs into the installer, but the file
    in `target/release` can stay unsigned, so the portable zip signs its
    own copies of `Zettelblock.exe` and `zblock.exe`.
  - Every Windows file of a release is signed. A check at the end of the
    signed build verifies every PE file with its timestamp
    (`signtool verify /pa /tw`): the
    setup, every file inside it (unpacked with 7-Zip of a pinned version and
    SHA-256), every NSIS plugin that the setup was packed from, and the files
    of the portable zip. One file without a valid signature stops the build.
    The plugin folder is read too, because 7-Zip does not list every plugin
    of an NSIS setup. The uninstaller inside the setup is not listed either.
    So the signing step checks each file right after its signature, the
    uninstaller included. makensis ignores the exit code of an
    `!uninstfinalize` command unless the line compares it, so the installer
    template requires success (`!uninstfinalize '...' = 0`), and an unsigned
    uninstaller stops the build.
  - The signed build copies Tauri's NSIS tools into the target folder anew
    each time, and the check confirms the SHA-256 of its 7-Zip on each run.
  - Every signature has an RFC 3161 timestamp (SHA-256) from
    `http://timestamp.acs.microsoft.com`. Artifact Signing certificates are
    valid for 3 days only, so the timestamp is mandatory.
  - The update key is fully separate from the Windows certificate.
  - The installer is the per-user NSIS installer, not MSIX, because MSIX
    ties updates to the publisher name.
  - A change of the certificate can reset the SmartScreen reputation for
    some weeks ("Windows protected your PC" again), and it can change the
    publisher name that Windows shows. Old releases stay valid through
    their timestamps, and updates keep working.
  - No signing gives instant SmartScreen trust, because the reputation
    grows with each signed release.
- **macOS.** The release signs the universal app and `zblock` ad hoc
  (`signingIdentity` "-"), with no Developer ID and no notarization, so
  the workflow has no notarization or stapling step. Apple silicon runs
  only signed code, and an app with no signature at all shows as
  "damaged", so the ad-hoc signature is the minimum. The build sets
  `minimumSystemVersion` 13.0, so Info.plist names macOS 13 as the
  minimum. Because the app has no Developer ID signature, Gatekeeper
  blocks the first start of a downloaded copy, and the user opens the app
  once with "Open Anyway" in System Settings, Privacy & Security. The
  button appears there only after that first attempt to open the app. The
  workflow checks the ad-hoc signature of the app and of `zblock`
  (`codesign --verify`), the minimum version in Info.plist, and both
  architectures (`lipo -archs`). The update file
  `Zettelblock-universal.app.tar.gz` comes from the same signed app.
- **Linux.** No system signing. The release lists SHA-256 checksums
  (`SHA256SUMS.txt`).
- **Version.** The version lives in `shell-tauri/app/tauri.conf.json`, the
  Cargo workspace (`shell-tauri/Cargo.toml`) and `Cargo.lock`, and the two
  `package.json` files (`shell-tauri/` and `web/`) with their locks.
  `shell-tauri/scripts/set-version.py <version> [--date YYYY-MM-DD]` sets
  all of them and the date of the release notes, and
  `set-version.py --check` runs in the release workflow, so a release
  never carries two versions.
- **Updates.** Zettelblock offers manual and automatic updates.
  - `tauri-plugin-updater` with signed updates (Ed25519, minisign format). One
    `latest.json` for each key, at `https://update.zettelblock.app/<key
    id>/latest.json`. Cloudflare R2 serves the files through that custom domain
    and holds only public release files. The download files of each release
    come from the same storage, through the second custom domain
    `download.zettelblock.app` (section 18.7). The address holds no version or
    system, and the check sends
    the User-Agent `tauri-plugin-updater/<plugin version>` and no cookie. The
    app checks only as the setting `updateMode` allows.
  - **Release notes in `latest.json`.** `notes` holds the English text of
    `publishing/release-notes/<version>.en.md` (the text below the front
    matter), and `notes_de` holds the German text of `<version>.de.md`. The
    plugin gives `notes` as the update body, and the extra field through
    the raw JSON of the update. The app shows the text in the UI language
    (section 20.2), with English as the fallback. The release workflow stops a
    public release without both files
    (`shell-tauri/scripts/check-release-notes.sh`). The `updateState`
    message carries both: `notes` and `notesDe` (null when `latest.json`
    has no `notes_de`).
  - **The version before an update** (`host.updatedFrom`, section 19.4). The
    Shell keeps the version of the last run in `last-version.txt` beside
    `settings.json`, as its own state and not a setting. At start it reads the
    file and writes the running version. A different version gives
    `updatedFrom` for this run, while a missing file (a new install) and the
    same version give null.
  - **The privacy note the user acted on** (`host.privacyNoticeSeen`, section
    19.4, section 19.5). The Shell keeps it in `privacy-notice-seen.txt` beside
    `last-version.txt`. A new install starts it at the installed version, and
    an update from a build without the file starts it at the version that ran
    before, so the note of that update still shows. Only the page sets it, with
    the page-only call `privacyNoticeSeen { version }` (a version such as
    1.0.0, else an error). The control channel and `zblock mcp` have no such
    method, so an agent cannot dismiss the note.
  - **The update key.** The key id is `1C6BF6CD9B8B233A`, and the public
    key is in `tauri.conf.json` (`plugins.updater.pubkey`). The private key
    is kept offline and is not in the repository or in CI. The release
    workflow builds
    without the key, and the update files are signed offline with
    `tauri signer sign --app-version` (with `TAURI_SIGNING_PRIVATE_KEY` and
    `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` set only in that terminal). The
    Tauri v2 updater has one public key in each build, so a key change
    needs a transition release that the old key signs and that carries the
    new public key. If the key is lost, installed copies can never update
    again, and each user must then download Zettelblock by hand. If the key
    leaks, an attacker can sign updates, so a new key must ship in a
    release at once.
  - **Setting `updateMode`** (one row "Updates", sections 19.4 and 19.5):
    - `manual`: Zettelblock checks only when the user selects "Check for
      updates". Then "Download and restart".
    - `notify`: Zettelblock checks at start and once a day. It shows
      "Zettelblock X is ready" with the release notes and a "Restart to
      update" button, and it installs only on the user's click.
    - `automatic`: Zettelblock checks, downloads in the background, and
      installs only at the next start, never while it runs. Where
      `canInstall` is false (zip, `.deb`, `.rpm`, a Mac app run from the
      disk image), the page does not offer it, and a stored `automatic`
      acts as `notify`: the Shell checks and shows "available".
    - `null` (new install): the first start asks with three answers:
      "Automatic", "Notify me", and "Manual", with "Automatic"
      preselected. Where `canInstall` is false, it offers only "Notify me"
      and "Manual", with "Notify me" preselected, and Settings shows a
      stored `automatic` as "Notify me" (section 19.5). An answer sets
      `updateMode`. If the user closes the
      question without an answer, nothing changes: `updateMode` stays null
      and Zettelblock asks again at the next start. Zettelblock never
      contacts the update server before an answer or a manual "Check for
      updates".
  - **Each system.** The Windows installer (NSIS) and the Mac app update in
    place, and macOS only when the user can write to the folder of the
    `.app` (not from the disk image or App Translocation). The AppImage
    replaces itself. The portable zip, `.deb`, and `.rpm` only show
    "available" with a link to the download page, because the user or the
    package manager owns that install (`canInstall` is false). Debug builds
    also have `canInstall` false.
  - **Web layer.** `updateState` and `updateCommand` (section 19.4).
  - **Implementation.**
    - `zettelblock_core::updates` holds the rules with unit tests: when the
      app checks by itself, the install kind (`canInstall`), the version
      compare, and the store of a downloaded update. `app/src/updater.rs`
      calls the plugin. The plugin has no permission for the page
      (`capabilities/main.json`) and never checks by itself.
    - Checks: Notify and Automatic check 5 s after the start and every 24
      hours while the app runs. An answer of Notify or Automatic (also the
      first-start answer) checks at once. A check runs only when no update
      is already downloaded.
    - The plugin verifies a download, and the Shell then keeps it as
      `update/pending.bin` with `update/pending.json` (the version and the
      raw `latest.json`) beside `settings.json`, for this instance. At the
      next start the Shell restores it with `restore_update`, checks the
      signature again, and drops it when it fails or is not newer. In
      Automatic mode a `canInstall` build then installs it before the
      window opens, and the other modes show it as ready.
    - `requireSignedVersion` is on: a signature must name the announced
      version (`tauri signer sign --app-version`), so an old signed release
      cannot be served as a new one.
    - Restart: the Shell first runs the steps of a quit (`prepare_exit`:
      the text of every tab is safe, the settings are saved). On Windows
      the plugin starts the installer with `/UPDATE` and the process ends,
      and on macOS and Linux the files are replaced and the app restarts.
    - The web view's folder on Windows: the processes of a web view keep
      its data folder until they have ended, which after a quit can take
      from under a second to over a minute on a busy machine, and the
      installer starts the new version as soon as its files are in place.
      A new version that finds the folder held cannot make its web view.
      So in the plugin's last step before it starts the installer
      (`on_before_exit`, after the installer is unpacked), the Shell hides
      the window, closes the web view's controller, and waits up to 30 s
      for this app's own web view processes to end
      (`updater::free_web_view_folder`, `stale_webview::wait_for_own`).
      Closing the web view is what lets them end while the app still
      runs. The wait ends nothing, and the update always goes on: a web
      view that does not close within 5 s, or processes that do not end
      within 30 s, are a line in the log. A normal quit does not do this.
    - Timeouts: 30 s to connect and 60 s between two reads, with no total
      limit, so a large update on a slow line finishes. The plugin stays
      on `~2.14`, because `configure_client` takes its `reqwest` builder.
    - Errors: `error` is a short English text, and `errorCode` is
      `unreachable`, `noUpdate`, `badSignature`, or `failed`. Refusals of
      `updateCommand` (no update, not ready, cannot install, already
      running) are errors of the call, with `native.updates.*` catalogue
      keys.
    - `latest.json`: `shell-tauri/scripts/make-latest-json.py` writes it
      from the `.sig` files of the offline signing and the release notes,
      and it never sees a key. It refuses a signature for another version,
      one with no version, or one from another key than the one in
      `tauri.conf.json`. Targets: `windows-x86_64`, `darwin-aarch64`,
      `darwin-x86_64`, `linux-x86_64-deb` and `linux-x86_64-rpm`, each with
      an address under `https://update.zettelblock.app/files/<version>/`. A
      `.deb` or `.rpm` copy looks up its own target first (the bundler
      marks the bundle type in the program), and only shows the new version
      with a link to the download page. The release has no AppImage, so no file
      takes the plain `linux-x86_64`. The Mac update
      file is `Zettelblock-universal.app.tar.gz`, made by
      `release-names.sh`.
    - Checks: `shell-tauri/tests/updates.py` (a throwaway key and a local
      server, all states except the install),
      `shell-tauri/tests/latest_json.py`, and
      `shell-tauri/tests/update_e2e.py`. The last one installs a separate
      test copy ("Zettelblock Update Test", own identifier, a built-in
      instance, installer flag `/NOOPTIONS`), updates it from 0.1.0 to
      0.2.0 in Automatic mode, uninstalls it, and checks that the normal
      install is unchanged. It runs on Windows only, so no automatic test
      covers the install on macOS or of the AppImage.
  - **Agents: read only.** `getSettings` includes `version` and `update`
    (`{ state, available }`), and the mode is `updateMode`. No method and
    no MCP tool installs an update or changes the mode: `updateSettings`
    from the control channel refuses the `updateMode` key, so only the
    user decides about network contact. Only `shellCall` from the web
    layer may set it.

### 18.9 CI (GitHub Actions)

The test workflow runs on every push. The other workflows in
`.github/workflows/` start by hand only (`workflow_dispatch`), and a comment at
the top of each file says what the workflow does and when to start it. Each
workflow reads the repository with `contents: read`, runs one start at a time
in its own concurrency group (a second start waits and cancels nothing), and
sets `timeout-minutes` on each job and on the long steps. Every action is
pinned to a full commit SHA with its tag as a comment, because a tag can move
and a SHA cannot, and a tool that a job downloads (cargo-about) is checked
against its SHA-256 before it runs. The jobs set up their tools with one
composite action, `.github/actions/setup`, which installs the Rust version that
`shell-tauri/rust-toolchain.toml` names, so that file is the one place
to change it. The same action caches the Rust and npm dependencies and sets up
Node 22 for the web layer. A job that runs no `npm ci` skips the npm cache, so
it never saves a cache under the key of `web/package-lock.json` that holds only
its own downloads. The jobs pin the Tauri CLI to
`@tauri-apps/cli@2.12.4`.

Actions runs the tests, the Mac checks, and the release build, and the release
build runs the tests again before it builds anything.

**`test.yml` (Tests).** It runs on every push, and also by hand, with no
secrets. Its job on `windows-2022` builds the web layer, because the app crate
embeds it, and then runs `npx vitest run` in `web/` and `cargo test --locked
--workspace` in `shell-tauri/`: the same suites as the `checks` job of the
release build. It also runs the checks of the test
page in the Chrome of the runner (`npm run harness`, with the frame-time
checks), strict because GitHub sets `CI`, and the test of the release-note
checker over the format samples. A second job on `ubuntu-22.04` runs
`cargo test --locked -p zettelblock-core`, so a push also tests the Unix halves
of the core.

**`macos-check.yml` (macOS check).** One job on `macos-15` with a limit of
40 minutes and no secrets, because it only reads the code. Its steps:

1. Check out and write the macOS version, the architecture, and the Rust
   version to `mac-run/versions.txt`.
2. Install Rust (the version of `shell-tauri/rust-toolchain.toml`) and Node 22
   with the setup action, and the .NET 10 SDK, which runs the C# test scripts.
3. Build the web layer (`npm ci` and `npm run build` in `web/`).
4. Run `cargo test --locked -p zettelblock-core`.
5. Build a debug app bundle without a signature
   (`tauri build --debug --bundles app`) and keep its `Info.plist`.
6. Build the `control_call` example, the test client for the Unix domain socket
   of the control channel (section 7).
7. Run `shell-tauri/tests/mac-check.cs` against the bundle, which also takes
   the screenshots with `screencapture`, then, when the bundle was built,
   `shell-tauri/tests/web-integration.cs`.
8. Upload the folder `mac-run` with all logs and screenshots for 7 days, also
   after a failure, so a failure needs no second run to diagnose.

**`release.yml` (Release build).** It has two inputs: `draft_release` makes a
draft GitHub release from the outputs (off gives the artifacts only), and
`public_release` marks a release for users, which turns the checks below from
warnings into stops. Its jobs:

| job | runner | does |
|-----|--------|------|
| `notes` | `ubuntu-22.04` | the test of the release-note checker over the format samples, then `shell-tauri/scripts/check-release-notes.sh` (the format of `publishing/release-notes/format-samples/README.md` and a release date, strict for a public release, else a warning) and `set-version.py --check` (one version in every file) |
| `notices` | `ubuntu-22.04` | cargo-about 0.9.3, then `rust-notices.py --check` and `npm-notices.py --check`: `THIRD_PARTY_NOTICES.md` must match `Cargo.lock` and `web/package-lock.json` |
| `checks` | `windows-2022` | builds the web layer, runs `npx vitest run` in `web/` and then keeps `web/dist` as the artifact `web-dist`, then runs `cargo test --locked --workspace` in `shell-tauri/` |
| `windows` | `windows-2022` | the web layer from `web-dist`, `zblock` (`stage-zblock.sh`), the NSIS installer with the install options (section 18.7), and the portable `Zettelblock-x64.zip`, unsigned, for the checks (section 18.8 says where the release files are signed) |
| `macos` | `macos-15` | the web layer from `web-dist`, then the universal app and `.dmg` (`universal-apple-darwin`, with a universal `zblock`) with an ad-hoc signature, then a check of the signature, of `LSMinimumSystemVersion` 13.0, and of both architectures (`lipo -archs`) |
| `macos-package` | `macos-15` | after `macos`, on its uploaded files: installs the two Python packages of the package check (wheels pinned by hash in `macos-package-requirements.txt`), stops when they do not import, runs `macos_package_test.py`, and checks the app of the update file and the Finder layout of the `.dmg` (`check-macos-package.py`). No third-party code runs in the job that builds the release files |
| `linux` | `ubuntu-22.04` | the web layer from `web-dist`, the WebKitGTK build packages (`libwebkit2gtk-4.1-dev`, `build-essential`, `libssl-dev`, `libxdo-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `file`), the core tests (`cargo test --locked -p zettelblock-core`, for the Unix halves of the core), then the `.deb` and the `.rpm` |
| `release` | `ubuntu-22.04` | reads the version once with `set-version.py --print`, which stops the job when the files do not agree or the value is not a version, waits for `macos-package`, collects the outputs of the three build jobs (the artifacts `release-*`), checks the four update files, writes `SHA256SUMS.txt`, and makes the draft release when `draft_release` is on |

The three build jobs start only after `notes`, `notices`, and `checks` pass,
so a public release without its notes, with notices that do not match the lock
files, or with a failing test stops before any build. The tests run on Windows,
the system that they run on day to day. The web layer is built once, in
`checks`, and only after its tests pass. The build jobs download that
`web/dist` (a missing artifact stops the job, and it is kept for 7 days like
the other artifacts, so a build job can run again on its own) and do not build it again,
because the build gives the same files on each system (the checkout has LF
line endings everywhere). Each build job gives its files the fixed names
of section 18.7 (`shell-tauri/scripts/release-names.sh`) and uploads them as an
artifact for 7 days. Only the `release` job has `contents: write`, which the
draft release needs.

- **Windows.** The job builds unsigned Windows files for its checks. The
  Windows files of a release are signed outside CI (section 18.8).
- **macOS signing.** The identity `-` signs the app and `zblock` ad hoc, with
  no Developer ID and no notarization. Section 18.8 gives the reason and the
  step that the first start needs. The job has no Apple secrets.
- **Linux.** The packages carry no signature, and `SHA256SUMS.txt` lists the
  checksums of all outputs.
- **Updates.** The update key never comes to CI. The `release` job checks
  that `Zettelblock-Setup-x64.exe`, `Zettelblock-universal.app.tar.gz`,
  `zettelblock_amd64.deb`, and `zettelblock-x86_64.rpm` exist and prints the
  command that signs each of them offline (`npx tauri signer sign`). After
  the offline signing, `shell-tauri/scripts/make-latest-json.py` writes
  `latest.json` from the `.sig` files, and `latest.json` and the update files
  go to the update host (section 18.8). The draft release is named
  `v<version>-draft-<run number>`, and its notes say that the update files in
  it are not signed and that the draft is not for users.

### 18.10 Error paths and performance targets

**Error paths.** `shell-tauri/tests/error_paths.py` runs one app with its own
instance and checks over the control channel that each failure gives a clear
error, keeps the user's text, and leaves the file on disk whole. It runs on
Windows and Linux:

- A save to a read-only file fails with the error of the system. The tab
  keeps its text and stays dirty, and the file keeps its old text.
- A file without read permission (Linux and macOS) gives an error on open.
- A path of more than 260 characters (Windows) opens, saves, and merges a
  change on disk.
- An unreachable network share gives "File not found" in under 0.1 s.
- A deleted file shows `deletedOnDisk`, and when it comes back, the tab
  follows it.
- A full disk fails the save, and the file keeps its old text. This check
  needs `--full-dir`, a small file system that the caller mounts, for example
  a 1 MB tmpfs.

The other error paths have their own tests: a locked file
(`shell-tauri/tests/web-integration.cs`, `saveFailed`), the three-way merge
with unsaved text (`tests/shell.cs`), and the image and link guards (the Rust
tests). Two rules come from these checks. A tab whose last write failed counts
as dirty until a good write, because the page clears its own flag when it sends
the text, so `TabInfo.dirty` and the tab dot would otherwise say "saved". A
full disk never cuts a file off in the middle of a write (section 18.3.1).

**Performance.** `shell-tauri/tests/perf.py` runs one app with its own
instance and a 1 MB markdown file and measures over the control channel. The
memory total counts the Shell and its descendants. macOS WebKit uses XPC
processes outside that tree, so its report gives Shell memory only and leaves
the total unset.
The notices-view test also skips its complete-memory assertion on macOS.

The merge delay runs from an append by another program until `Doc.external` has
merged the text in the page, which a hook of the `debug` call records. A
release build has no `debug` call, so there the script polls the text. The
test client reads each reply in blocks, because a client that reads one byte
at a time adds seconds to every measure. Medians of 10 runs, in ms:

| | Release build (Windows) | Debug build (WSL) |
|---|---|---|
| Start with the file, until the editor holds it | 1818 | 2516 |
| Open a second 1 MB file | 60 | 153 |
| `read` | 24 | 79 |
| `replace` (one line) | 14 | 29 |
| `setText` (whole text) | 32 | 127 |
| `flush` and `save` | 53 | 92 |
| Merge delay | 138 | 151 |
| Memory: Shell process / with the webview (MB) | 70 / 640 | 215 / 679 |

- The merge delay is the 75 ms debounce of the watcher, plus about 50 ms in
  the Shell (read, compare, post) and about 20 ms in the page
  (`Doc.external`).
- **Target:** a 1 MB file shows a change on disk within 300 ms (median) and
  500 ms (95th percentile). The release build meets it with a p95 of 166 ms,
  and `perf.py` exits with 1 when an app misses it.
- `perf.py --log <file>` keeps the output of the app, so a run that ends with
  the app gone leaves a trace.

## 19. Web-layer window UI

### 19.1 Scope

The window UI lives in the web layer, which makes it the same on Windows,
macOS, and Linux: the tab strip (with the leaf, the scroll arrows, and
rename), the window controls, the Settings popup, the shortcut and spell
language settings, the dialogs, and the context menus. The Shell keeps the
disk, the window, the native file dialogs, spell check, and the control
channel (section 18).

- **Code.** The UI is plain TypeScript and CSS in `web/src/ui/` with no
  framework, and each part is one module: `chrome.ts` (layout),
  `tabstrip.ts`, `controls.ts` (window controls), `settings/` (popup and
  sections), `dialog.ts`, and `menu.ts` (the menu of section 12.1, shared).
- **Layout.** The page has two rows, the chrome row (the tab strip, 40 px)
  and the editor row (`#app`, sections 5 and 12). When the Linux setting
  "Use system title bar" is on, the window manager draws a title bar above
  the page, and the chrome row then has no controls and no drag area.
- **Colours** come from the theme variables (section 11.2), so the chrome and
  the editor always match, while the Shell still gets `palette` so that it
  can paint the window background before the page loads.
- **Fonts.** Text uses Segoe UI Variable on Windows, the system font on
  macOS (`-apple-system`, SF Pro), and the desktop UI font on Linux
  (Cantarell, Ubuntu, Noto Sans, then `system-ui`), although the `papier`
  theme keeps its serif stack. For code, Cascadia Code ships in the bundle
  (SIL Open Font License) so that code looks the same on every system, with
  SF Mono, Menlo, and DejaVu Sans Mono as the fallbacks.
- **Local files.** The Editor builds image URLs from `host.fileUrlBase`
  (section 18.3.6).

### 19.2 Tab strip

The strip keeps the look and the behaviour described in section 4 and 14.

- From left to right, the strip holds the room `insetLeft` (macOS traffic
  lights), the window controls when they are on the left (Linux), the leaf
  (when `showLogo` is on), the left scroll arrow, the tabs, the right
  scroll arrow, the `+` button, the empty drag area, the cog, and the
  window controls when they are on the right (Windows, Linux).
- **The leaf:**
  - macOS never shows it, and the "Show logo" setting is hidden there.
  - Windows shows it by default.
  - Linux has it off by default for the `yaru` style (GNOME, Ubuntu) and on
    by default for `breeze` (KDE) and `neutral`, and the setting shows.
  - Linux with the system title bar has no leaf in the tab row.
  - The default comes from `host.platform` and `windowState.buttonLayout.style`,
    and `showLogo` in the settings stays null until the user changes it, so
    the default follows the system.
  - The leaf acts like the empty title bar around it: a press and drag moves
    the window (`startDrag`), a double-click does what a double-click on
    the title bar does, and a right-click opens the title bar menu. Because
    it shows only with the page's own title bar, the system title bar is
    never affected.
- **Tabs.** Each tab has the file name as its title, a dot for unsaved edits,
  the close button, and 8 px top corners, and the active tab joins the editor
  surface. A tab is from 96 px to 275 px wide, wider when the strip has room. A
  middle-click closes a tab, and a drag reorders it once the pointer has moved
  4 px. The tooltip shows the path and the view mode (section 17.3), and
  "Deleted on disk" when it applies. The close button shows on the active tab
  and on a tab under the pointer, while an unsaved tab shows its dot there
  instead until the pointer is on it. The dot and the close button take no
  layout space, because they lie over the end of the title with a short fade in
  the colour of the tab behind them, so a hover or a tab switch never changes a
  tab width or the truncation of a title. The close button is not in the Tab
  order, so the keyboard closes a tab with Ctrl+W or the tab menu (the context
  menu key or Shift+F10). The harness check `tabHoverCheck` guards the layout.
- **Overflow.** When the tabs do not fit, they scroll: the arrows at both
  ends and the mouse wheel move them, and the active tab scrolls into view.
- **Rename** (section 14.2): a double-click on the title, or "Rename" in the tab
  menu, turns the title into an inline text box, where Enter commits, Esc
  cancels, and focus loss commits. An error shows under the tab for 4 s.
- **Tab menu:** Rename, View as (Markdown, Plain text, Table, see section 17.3),
  Render HTML (a checkmark, markdown tabs only, see section 5.1), Reveal in
  Explorer / Show in Finder / Show in folder (text by platform), Copy path,
  Close, Close other tabs.
- **Drag area.** A press on an empty part of the strip sends
  `windowCommand` `startDrag`, and a double-click does
  `windowState.doubleClick` (maximize, minimize, menu, or nothing). A
  right-click shows the web menu of the title bar on every platform, which
  starts with New sheet and Reopen closed tab and their chords. With the
  custom title bar, the menu then has Minimize, Maximize or Restore (macOS:
  Zoom), and Close window (Windows: Alt+F4), but with the system title bar
  the system draws the window items, so the menu has the first two only.
  Alt+Space still opens the system menu on Windows. The tab menu has Reopen
  closed tab too, below Close other tabs.
- **Keyboard.** The tabs are a `tablist`, in which Left and Right move
  between tabs when the strip has focus, while Ctrl+Tab, Ctrl+Shift+Tab, and
  Ctrl+1 to Ctrl+9 stay (section 13). The other keys work as follows:
  - F6 moves the focus to the next region of the window, and Shift+F6 to the
    previous one, in the order of the tab strip, the editor, the first-start
    card, and the card of the privacy note (section 19.5), each when it shows.
    F6 does nothing while the What's new modal is open, and it also does
    nothing while Settings, a dialog, or a menu is open.
  - Home and End go to the first and the last tab, F2 renames, and
    Shift+F10 or the menu key opens the tab menu.
  - Esc on a tab, on +, or on the cog gives the focus back to the editor.
  - The Tab order of the row is the active tab, +, and the cog, each with a
    focus ring, while the window buttons stay out of it, as in native
    windows.
  - While the keys move through the tabs, the focus stays on the tab that
    shows, but a click on a tab puts the focus in the editor.
  - The first-start card never takes the focus by itself.

### 19.3 Window controls

| platform | controls |
|----------|----------|
| Windows | HTML on the right: minimize, maximize or restore, and close, at 46 x 40 px in Segoe Fluent Icons. Close shows `#C42B1C` with a white glyph on hover (section 18.3.8). |
| macOS | none in HTML, because the native traffic lights sit in the room `insetLeft`. |
| Linux, custom title bar | HTML, with side, order, and style from `windowState.buttonLayout`. The styles are `yaru` (round buttons, GNOME), `breeze` (KDE), and `neutral` (others), and the accent colour comes from `accentColor` where the style uses one. |
| Linux, system title bar | none in HTML. |

- When `maximized`, `tiled`, or `fullscreen` is true, the web layer squares
  the window corners (Linux) and shows the restore glyph (Windows).
- When the Shell says that the window manager gives no native edges
  (`windowState.edgeResize`), the Linux window edges get 6 px resize zones
  that send `startResize` with the edge.

### 19.4 Messages between the web layer and the Shell

The transport is the one of section 18.4, with `invoke("editor_message", {
message })` from the web layer and the `Channel` of `editor_connect` from the
Shell, and the messages of sections 6, 11.3, 13.3, 15, 16.3, and 17.6 stay as
they are.

**No persistent browser storage.** The page uses no localStorage,
sessionStorage, IndexedDB, caches, service workers or cookies.
The Shell stores settings, tabs and text received from the page.
`web/test/no-web-storage.test.ts` fails when the page's own code in
`web/src` starts to use one of these stores.

**One request and reply pair.** The window UI asks the Shell with the same
methods as an agent (section 7), so the UI and the agents follow one set of
rules (section 18.4):

| direction | message | fields |
|-----------|---------|--------|
| web to Shell | `shellCall` | `callId`, `method`, `params` |
| Shell to web | `shellReply` | `callId`, `result` or `error` (`{ message }`) |

`method` is either a method of section 7 (`new` and `save` without a path,
`closeTab`, `focusTab`, `rename`, `setViewMode`, `setTheme`, `getSettings`,
`updateSettings`, `setContentWidth`, but not `open`, because the page never
names a file path) or one of the window methods:

| method | params | result |
|--------|--------|--------|
| `windowCommand` | `action`: `minimize`, `maximize`, `restore`, `close`, `startDrag`, `startResize` (with `edge`: `n`, `ne`, `e`, `se`, `s`, `sw`, `w`, `nw`), `showMenu` (with `x`, `y`) | `{ ok }` |
| `tabOrder` | `order`: list of docIds, `activeTabId` | `{ ok }`. The user moved or activated a tab. `order` acts inside each pane only, and the pane of `activeTabId` becomes the active pane. |
| `paneMoveTab` | `tabId`, `paneId`, `side` (`left`, `right`, `top`, `bottom`, or null to join the pane), `index` | `{ ok }`, or an error at the limit. Page-only. `index` is the gap in the pane's list before the move, and after the move the tab shows and its pane becomes active. |
| `paneFocus` | `paneId` | `{ ok }`. Page-only. |
| `paneSizes` | `splitId`, `sizes`: one positive number for each child | `{ ok }`. Page-only, sent when the divider is released. |
| `panesCollapsed` | `collapsed` (bool) | `{ ok }`. Page-only. A narrow window draws only the active pane, and `zblock tabs` says so, but commands count the panes of the tree, not the panes drawn. |
| `fileDropPlace` | `dropId`, `paneId` (null: the active pane), `side` (as `paneMoveTab`), `index` | `{ ok }`, false when the drop is gone. Page-only. This is the answer to `fileDrag` with `drop`: all files go to one pane in their order, the first one shows, and a side that the limit refuses joins `paneId`. |
| `reopenClosedTab` | none | `{ tab }` or `{ tab: null }` |
| `closeOtherTabs` | `tabId` | `{ ok }` |
| `revealInFolder` | `tabId` | `{ ok }` |
| `openDialog` | `filters` (list of `{ name, extensions }`), `multiple` | `{ paths }` (empty on cancel), and the Shell opens the files. |
| `saveDialog` | `tabId`, `defaultPath` | `{ path }` or `{ path: null }`, and the Shell saves the tab there. |
| `folderDialog` | `defaultPath` | `{ path }` or `{ path: null }` |
| `clipboardRead` | none | `{ text, html }`, where `html` is the copied fragment, or null when the clipboard has no HTML, and `text` is "" when the clipboard has only HTML. |
| `privacyNoticeSeen` | `{ version }` | `{ ok }`. The user opened the link of the privacy note of that version, or closed it (section 19.5), and the Shell stores it in its own state (not in settings) and sends it as `host.privacyNoticeSeen`. Page-only: no pipe method. |
| `spellInfo` | none | `{ supported: [{ tag, name }], addHint: { kind, target } }` (section 18.3.9) |
| `openExternal` | `target`: a URL or `ms-settings:` link from the UI (About links, "Add languages") | `{ ok }` |
| `agentsInfo` | none | `{ agents: [{ id, name, detected, installed, current, path }], cli, skill, agentsMd, mcpJson }` (section 8.1) |
| `agentConnect` | `agent` (`claude`, `codex`, `opencode`), `remove` (bool) | `{ ok, path }`: the skill file that the agent loads, or the removed file (section 8.1) |
| `setAgentPermissions` | some switches, for example `{ "replace": false }` | The settings. Page only, because no control method changes the switches (section 8.2). |
| `updateCommand` | `action`: `check`, `download`, `restart` | `{ ok }`, while the result comes in `updateState`. |
| `readNotices` | none | `{ text }`: THIRD_PARTY_NOTICES from the install folder (section 19.5, About). |
| `appMenu` | `action`: `status`, `add`, `remove` | `{ available, added, path }`. Linux AppImage only (section 18.6), where Settings, Files shows Add or Remove. |

**Shell to web, without a request:**

| message | fields | meaning |
|---------|--------|---------|
| `host` | `platform` (`windows`, `macos`, `linux`), `version`, `fileUrlBase`, `instance`, `locale` (the language of the system, for example `de-DE`, section 20.2), `updatedFrom` (the version that ran before, on the first start after an update, and null after an install and on all other starts, because the Shell keeps the last run version in its own state, section 19.5 What's new), `privacyNoticeSeen` (the version of the last privacy note that the user closed or read, or the installed version after an install, section 19.5), `writeAcks` (true: the Shell answers each `changed` with `written` or `writeFailed`, section 3.2). A host without the Shell can add `settingsSections` (the sections that Settings shows) and `editorMenu: true` (the editor menu of section 19.6 opens on a right-click without the chrome row). | Once after `editor_connect`. |
| `windowState` | `maximized`, `fullscreen`, `focused`, `tiled`, `titleBar` (`custom` or `system`), `insetLeft`, `buttonLayout`, `doubleClick`, `accentColor`, `edgeResize` | At start and at each change. The window fields below describe the values (section 18.3.8). |
| `tabState` | `tabs`: list of `TabInfo` (section 7, with `mode` and `tooLarge`) in the flattened order of the tree, `activeTabId` (the tab that shows in the active pane), `layout`: `{ type: "pane", id, tabIds, showing }` or `{ type: "split", id, dir: "row" or "column", sizes, children }` | The full list after each change (open, close, rename, Save As, delete on disk, a mode switch, an agent request, or a change of the panes), from which the web layer draws the strip and the panes. Ids stay stable while the pane or split exists, and without `layout` one pane holds all tabs. |
| `fileDrag` | `phase`: `over` (with `x`, `y`, on enter and each move), `leave`, or `drop` (with `x`, `y`, `dropId`), with the position in CSS px of the page. | A file drag from outside the window, for which the page draws the same zones as for a tab and answers a drop with `fileDropPlace`. Without an answer within 500 ms, the files open in the active pane. |
| `settingsChanged` | the full settings of section 11.6 | After each change, also a change by an agent. |
| `command` | `action` (an action of section 13.1, for example `settings`, `nextTab`) | A macOS menu item or a Shell chord asks the web layer to act, and the page runs `settings`, `find`, `findReplace`, `widthNarrower`, `widthWider`, `widthFull`, `undoAgentChange`, `redoAgentChange`, and `agentHistory` as their chords do. |
| `updateState` | `mode`, `state` (`idle`, `checking`, `upToDate`, `available`, `downloading`, `ready`, `error`), `current` (the running version), `version` (the new version), `notes` (markdown, English), `notesDe` (markdown, German, from `notes_de` of latest.json, null when missing), `progress` (0 to 1, posted at most every 250 ms), `error` (English text), `errorCode` (`unreachable`, `noUpdate`, `badSignature`, `failed`, or null), `lastCheck` (ISO time or null), `canInstall`, `downloadUrl` | At start and at each change (section 18.8). The installation rules below determine whether the UI offers installation or a link to `downloadUrl`. |
| `dialog` | `dialogId`, `kind`: `unsavedClose` (with `name`), `deletedOnDisk` (with `name`), `saveFailed` (with `path`, `error`), or `message` (with `level`, `title`, `text`) | The Shell asks the user (section 19.6), and the page answers with `dialogResult` (`dialogId`, `choice`: `save`, `discard`, `cancel`, or `ok`). There is one dialog at a time with no timeout, and a kind that the page does not know gets `cancel` at once. `closeTab` and `closeOtherTabs` answer after the dialog, so they have no time limit. The window close asks nothing about untitled tabs, because their text comes back (section 3.2). The page can also show the kind `unsavedQuit` (with `names`), which the Shell does not send. |
| `captionHover` | `button` (`maximize`), `hover`, `pressed` | Windows only, for snap layouts (section 18.3.8): a native child window of the Shell covers the maximize button, so the page gets no pointer events there and shows the hover and pressed look from this message, while the Shell does the click. The page sends `captionRect` (`button`: `maximize`, `rect`: `{ x, y, width, height }` in CSS px of the page, or null when the button goes away) when the button appears, moves, or changes size. |

**Window fields.** `windowState` describes the native window (section 18.3.8):

- `tiled` reports Linux tiling, and `insetLeft` uses CSS px.
- `buttonLayout` gives `side` (`left` or `right`), `buttons` in display order,
  and `style` (`windows`, `yaru`, `breeze` or `neutral`).
  On macOS it is `{ side: "left", buttons: [], style: "neutral" }`.
- `doubleClick` is `maximize`, `minimize`, `menu` or `none`.
- `accentColor` is `#rrggbb` or null.

The `showMenu` window command takes `x` and `y` in CSS px of the page.
It opens the system window menu for the Linux double-click setting `menu`.
A right-click opens the web menu of section 19.2.

**Spell info.** The `spellInfo.addHint.kind` values are `settings`, `packages` and `none`
(section 18.3.9).

**Update installation.** `updateState.canInstall` is true for the Windows
installer, AppImage and a Mac app in a folder that the user can write.
It is false for the portable zip, `.deb`, `.rpm`, and a Mac app on the disk
image or in a folder that the user cannot write.
The UI shows a download link when installation is unavailable (section 18.8).

**Keys.** The web layer owns the actions that only touch the UI, which are
`settings`, `nextTab`, `previousTab`, Ctrl+1 to Ctrl+9, and rename, while the
other Shell actions of section 13.1 (`newTab`, `openFiles`, `save`, `saveAs`,
`closeTab`, `reopenClosedTab`, zoom) stay `shortcut` messages to the Shell. The
web layer gets the `cmd` modifier of section 18.3.8.

**View state.** The Shell stores `viewState.state` as it is, including
fields that it does not know (section 15, table sizes).

**Tabs.** The web layer owns the order of the tabs and the active tab and
reports each change with `tabOrder`. The Shell stays the source of
`TabInfo` for agents (docId, path, dirty, deletedOnDisk, mode), and it
forwards each tab change by an agent to the web layer with `tabState`.

**Panes.** The Shell owns the tree of panes (`zettelblock_core::panes`) just
as it owns the tabs, so tabs restore before the page loads and agent
commands get an answer without the page, while the page draws the tree and
sends moves.
- **Limit.** The Shell enforces 3 panes across and 3 down, and pixel limits
  belong to the page.
- **Closing.** When a tab closes, the neighbour in the same pane shows, and
  an empty pane goes away and its split collapses, but the user closing the
  last tab of the window still exits.
- **Keys.** Next and previous tab walk all tabs across panes.
- **Restore.** `settings.windows` holds one entry, for the one window
  (section 18.3.8), with `layout` in paths and no ids, and it is absent while
  there is one pane. A tab with no file and a file that does not open drop
  out, and a layout that is not a valid pane tree gives one pane.
- **File drags.** `fileDrag` positions are in CSS px on each system, even
  though Windows gives physical pixels while macOS and Linux give logical
  units (wry `drag_drop.rs`).
- **Agents.** `open` takes `place` with a `side` (`right`, `left`, `above`,
  `below`, or `with`) and a `tabId` or `path`, which names a new pane beside an
  open tab, or its pane, and a file that is open moves there. It needs the
  switch `arrange` as well as `open` (section 8.2), and the place is checked
  before a file is made, so a refusal leaves nothing behind. Like every
  agent's open, a placed open stays in the background unless the agent asks
  for `focus` or `front` (section 7): the user's pane, tab and caret stay,
  and the page puts the keyboard focus back on the same element after the
  tree changes. `listTabs`
  adds `panes` (`position` such as "right, top", `active`, `showingTabId`,
  `tabIds`) and `collapsed`, and each tab adds `pane` and `showing`, but
  agents get no pane ids.
- **No file.** A control call with no `tabId` goes to the tab that shows in
  the active pane, with any number of panes. Because the focused tab can
  change while an agent works, the skill tells an agent to find the tab once
  and name it, and when the command names none, `zblock` reports the tab it
  used with a line on stderr (stdout of `read` stays the exact text) and
  `focusedTab` in `--json` and in MCP results. `resolveTab` also gives that
  tab's `path` and `title`, with no list of tabs.
- **Layout.** `zblock panes` and the MCP tool `list_panes` print it from
  `listTabs`, so the switch "List the open tabs" covers them, while
  `zblock tabs` stays a plain list. An error for a `place` that is not open
  lists the open tabs, unless that switch is off.

**Settings keys** stay flat: `systemTitleBar` (bool, Linux), `updateMode`
(`manual`, `notify`, `automatic`, or null before the first-start
question), and `showLogo` (bool, or null for the system default). Only the
web layer sets `updateMode`, through the Updates row, which calls
`updateSettings` through `shellCall`. The Shell refuses `updateMode` from
the control channel (agents, CLI, MCP), so only the user decides about
network contact (section 18.8).

### 19.5 Settings popup

Settings opens in a popup with room, and each change applies at once and
persists.

- **Shape.** The popup grows and shrinks with the window: it takes about
  80 % of the window width and height, keeps at least 32 px from the window
  edges, measures at least 640 x 480 px where the window has the room, and
  stays at most 1100 x 800 px so that lines stay short on large screens. A
  window under 720 x 560 px keeps a 12 px margin, and the popup fills almost
  all of it. The size changes live with the window, and while the navigation
  keeps its width, the content takes the rest and scrolls. The popup has a
  corner radius of 8 px, a soft shadow, and a light dimmed backdrop. Esc,
  the close button, or a click on the backdrop closes it, while the cog and
  Ctrl+Comma open it. Focus stays inside it while it is open and goes back
  to the editor when it closes.
- **Left navigation** (about 180 px) lists Appearance, Editor, Spell check,
  Files, Agents, Agent permissions, Shortcuts, Updates, and About, and the last
  section stays selected while the app runs. Agent permissions (section 8.2)
  starts with two paragraphs, which explain what the switches cover and that
  they do not stop an agent that changes files on disk with its own tools (with
  the limit of the History, section 8.2 Limits). A summary line follows ("All
  actions are on" or "2 of 24 actions are off", with Turn all on and Turn all
  off), and after it comes one switch for each action in five groups, where
  each row names its zblock command. A Shell without the switches gets a short
  note instead.
- **Settings search** (`web/src/ui/settings/search.ts`). A search field
  sits at the top of the side column, above the sections, and Ctrl+F (Cmd+F
  on macOS) in Settings goes to it. A muted magnifier (Lucide "search", the
  set of the format toolbar) sits at the start of this field and of the
  Shortcuts search field, before the placeholder. The magnifier is only
  decoration: the placeholder and the name of the field stay plain text.
  - The index has each row label and help text, each group and section
    name, and a short keyword list for each row (for example dark and night
    find Mode, while font size and bigger text find Zoom). Shortcut actions
    and their chords are in it too, and so are the Agent permission rows.
  - Each word of the query must occur, and case does not matter. In the query,
    ae, oe, ue, and ss match ä, ö, ü, and ß, while a letter with an accent
    matches the plain letter. The search reads the keywords both in the UI
    language and in English (section 20.3).
  - While the field has text, the main pane shows the results: each section
    with a match appears under its name with only the matching rows, and the
    match is marked in the label. A match on a section or group name shows
    all of it. The rows are the live controls of the sections, so a setting
    changes right in the results, and a match inside the closed Advanced
    area opens it.
  - A section name in the results opens that section and highlights the
    first matching row for a moment (Advanced opens when the row is in it).
    For Shortcuts, the section opens with the same text in its own filter
    (section 13.1), and a section in the navigation also ends the search.
  - Keys: Down moves from the field into the results, Esc clears the
    search, and the next Esc closes Settings. With no match, the pane says
    `No setting matches "text".`, and a live region tells screen readers the
    number of matches.
- **Content.** Each section has a title, 28 px padding and at least 20 px
  between rows. Short, muted help text sits below its setting, and controls align in a
  right column. Long sections scroll.
- **Group titles.** A group title shows only when its section has more than
  one group. One rule in the rendering (`applyGroupTitleRule`) handles this
  with no special cases: a single group hides its title on screen but keeps
  it as the accessible name of the group, so screen readers still read it.
  Appearance, Editor and Shortcuts have one group each.
- **Sections:**
  - Appearance: mode (System, Light, Dark), the four theme tiles (larger),
    "Show the logo" (key `showLogo`), and on Linux "Use system title bar"
    (`systemTitleBar`, section 18.3.8) with help text. Below them sits a closed
    area "Advanced", a native `details` element that is closed by default and
    keeps its open or closed state while the app runs, although the settings do
    not store it. It holds the group Element colors (section 11.1, with larger
    swatches), then the group Agent changes with two rows: the highlight
    duration (`flashSeconds`, section 3.5: Off, 1 s, 2 s, 3 s, 5 s, and a short
    note in a Shell without the setting) and the highlight colour
    (`colors.flash`: Theme or a named colour). The area is not a peer group, so
    the Look title stays hidden. A link to "advanced" (the harness,
    `show('advanced')`) opens Appearance with the area open. The preview card
    of a theme tile takes the full width of its button, border and padding
    included (`box-sizing: border-box`), and its three sample lines have an
    explicit width. A native button gives an empty child no width of its own,
    so without them the preview shrinks to a narrow strip in WKWebView.
  - Editor: zoom ("The size of the text in your files.", section 11.3), column
    width (with "Full width"), the format toolbar, line numbers, and the word
    count (section 5). Each of the last three shows only when the Shell knows
    its setting, and spell check on or off is in its own section.
  - Spell check: the switch, the languages as a checklist inline (from
    `spellInfo`), the hint to add languages for the platform, and the
    personal word list inline with a remove button for each word.
  - Files: where new sheets go (section 14.1) with the folder picker
    (`folderDialog`), and the list of file types and their default view
    (section 17.2, read-only).
  - Agents (section 8.1): each coding agent (Claude Code, Codex, OpenCode) with
    its state and Connect, Update, or Remove, then an AGENTS.md block and the
    skill to copy, then the MCP JSON for other apps in a closed fold, and long
    lines wrap. "Copy the block" and "Copy the skill (SKILL.md)" sit side by
    side in one row under the block, left aligned and each with its own
    "Copied.", and the row wraps only on a narrow window.
  - Shortcuts: the search field at the top left and "Reset all" at the top
    right, on one line above the list, followed by the shortcut list inline
    (section 13.1) with the filter, recording, conflicts ("Replace" or "Cancel"
    inline in the row), and reset for each row.
  - Updates: the Updates area (below), as its own section before About, and
    the update dot of the navigation sits on Updates.
  - About: the version, the licence (MIT), a short
    legal notice, and "View the license", which shows LICENSE.md inside the
    popup (bundled at build time, so it is the text of the same commit), the
    website, the privacy line ("Zettelblock has no telemetry"), and
    "Third-party licenses". That item opens the THIRD_PARTY_NOTICES file of
    the install folder (`readNotices`) in a readable, scrollable view inside
    the popup with a Back button. The file is about 400 KB, and because a
    text over 50 KB lays out only the blocks near the view
    (`content-visibility: auto`), it opens in about 0.1 s in the app
    (`shell-tauri/tests/notices_page.py`, harness `noticesSizeCheck`). The
    file stays in the install folder.
- **Thank-you note.** About has a row "Thank-you note" (German
  "Dankeskarte") with the button "Support Zettelblock", which opens
  `https://zettelblock.app/support/` (German `/de/unterstuetzen/`) in the
  browser through `openExternal`, while the app itself makes no network
  call. The website link in About follows the UI language too.
- **Updates.** The Updates area is its own section, Settings, Updates.
  - Mode: Automatic (Zettelblock checks at start and once a day, downloads
    updates in the background, and installs them at the next start),
    Notify me (Zettelblock checks at start and once a day, shows a dot, and
    asks before it installs), or Manual (Zettelblock checks for updates only
    when the user clicks "Check for updates"). The settings key is
    `updateMode`. Settings shows the choices with the labels of the
    first-start card (two of them on a copy that cannot install, see below),
    followed by the link "Privacy notice" to
    https://zettelblock.app/privacy/#updates (German:
    /de/datenschutz/#updates). The website, support and privacy links in
    About also follow the UI language (/de/, /de/unterstuetzen/,
    /de/datenschutz/), while the licence opens as text inside the app.
  - The area shows the current version, the time of the last check, and
    "Check for updates".
  - When an update exists, the area shows its version, the release notes
    rendered as markdown (read-only, links open in the browser), and one
    button: "Download and restart" (state `available`) or "Restart to
    update" (state `ready`). During the download a slim progress bar shows,
    and an error shows as one calm line with "Try again". That line is the
    catalogue text of the Shell's `errorCode` (`unreachable`, `noUpdate`,
    `badSignature`, `failed`), so it follows the UI language, and for an
    unknown code it is the Shell's English `error`.
  - With `canInstall` false, the button is the link "Get it on
    zettelblock.app" to `downloadUrl`.
  - **A copy that cannot install.** Where `canInstall` is false (a package,
    the portable zip, a Mac app run from the disk image), Automatic and
    Notify behave the same, so Settings and the first-start card show only
    Notify me and Manual. The help under Notify me then says that this copy
    cannot install updates itself and that the new version is on
    zettelblock.app. A stored `automatic` shows as Notify me there and stays
    stored, so the same settings keep Automatic on a copy that can install.
    One function picks the choices and their texts for both places
    (`updateChoices` and `shownUpdateMode` in
    `web/src/ui/settings/model.ts`), and it reads `canInstall` from
    `updateState`.
  - **The dot.** In the states `available`, `downloading` and `ready`, a
    small accent dot shows on the cog and on "Updates" in the navigation, so
    it does not go off during a download. There is no pop-up and no toast
    while the user writes.
  - **First start.** While `updateMode` is null, a small card at the bottom
    right of the window (320 px) asks "Updates" with the answers
    "Automatically check for updates online and install them" (preselected),
    "Notify me when there is an update available online", and "Manually
    check for updates online", then one footer row with the link "Privacy
    notice" on the left, in line with the radio buttons, and "Confirm" on
    the right, both centred on one line. Each label says that the app goes
    online, so the card needs no other line, and the server, the country,
    and the data are on the privacy page. The card does not block typing.
    One confirm sets `updateMode` (`automatic` when the user keeps the
    preselection, `notify` on a copy that cannot install), while the close
    button sets nothing: `updateMode` stays
    null, Zettelblock stays offline, and the card shows again at the next
    start. Zettelblock contacts no update server before an answer or a click
    on "Check for updates" (section 18.8). Automatic installs only at the next
    start, and with `canInstall` false it only shows `available`.
  - **What's new** (`web/src/whatsnew.ts`, `web/src/ui/whatsnew.ts`).
    On the first start after an update, a modal shows "What's new in
    <version>", the highlights, and the link "All changes" to the website
    changelog (EN https://zettelblock.app/changelog/, DE
    https://zettelblock.app/de/aenderungen/).
    - The notes files (`publishing/release-notes/<version>.<en|de>.md`) are
      read two ways. `notesProblems` checks a file strictly against every
      rule of the format, the front matter, the 3 to 5 bullets and a length
      warning, and a Vitest test runs it on the shared samples of each rule
      (`publishing/release-notes/format-samples/`, with the expected result
      of each in `cases.json`) and on every shipped file. At run time
      `parseNotes` reads tolerantly instead, so a damaged file in an install
      shows no What's new rather than an error.
    - The modal sits in the middle over a backdrop and makes the rest of
      the page inert. The backdrop starts below the title row, which keeps
      its colours: the window controls, the drag area and the resize edges
      stay usable, while the tabs, + and the cog take no input
      (`ModalFrame`, which `Chrome` gives the modal). Without the page's
      title row, the backdrop covers the whole window. The width is 60 % of
      the window, at least 600 px where there is room and at most 720 px,
      and the height follows the content: the modal is as tall as the
      taller of its two columns, up to the window, after which the columns
      scroll. Beside a promo, "All changes"
      sits at the bottom edge of the notes column, so when the promo is the
      taller column the link ends level with it and leaves no empty space
      below the notes. The modal takes the focus, Tab goes round inside
      it, and Esc and the × close it. The editor keys wait while it is
      open, and F6 does nothing then. The × has the same distance to the
      top and the right edge, in the modal and in the small card.
    - The left column holds the notes: the title row with the × on its
      right, the privacy box (when the privacy notice changed), the
      highlights, and "All changes". The right column is the promo slot,
      with an image, a short text, and one button that opens an https
      address in the browser. The promo column takes 36 % of the width, at
      least 240 px, and both columns have 32 px of side padding. The button
      label stays on one line, so a longer label makes the column wider. On
      a narrow modal (580 px or less) the columns stack with the notes
      first, each at the height of its content, and the whole modal
      scrolls. In a light theme the promo image blends into the promo
      background (multiply), so the light panel of the image shows no pale
      oval on a warm theme.
    - With no promo in the build, or a promo file with no bundled image,
      the modal shows only the notes in one column, 560 px wide and as tall
      as the notes.
    - The promo shows the text for the thank-you note. A Vitest test stops
      the build when a promo file names a licence, a supporter or a tip.
    - The promo comes from one file for each language next to the release
      notes, `publishing/release-notes/promo.<en|de>.md`: front matter with
      `image_light`, `image_dark` (repository paths, WebP or SVG),
      `button_label` and `button_url`, then 2 to 3 short sentences of plain
      text. A missing German file falls back to English. The build bundles
      the promo files and the images they may use (the images in
      `publishing/release-notes/`), so the slot needs no network, and a
      release can show other content (for example another product) without
      a code change. The theme picks the light or the dark image. The image
      is decoration (the text says it all). Without a promo file the notes
      take the whole modal. The first content is the support illustration
      (`spot-support-light.svg` and `spot-support-dark.svg`), the text for
      the thank-you note, and a button to
      https://zettelblock.app/support/ (DE /de/unterstuetzen/).
    - Promo rules: the promo shows only in this modal, never on a normal
      start, in the privacy note, or on its own. With What's new off there
      is no modal and no promo. A click on the promo button does not count
      as seen for the privacy note. An ad for another product sets
      `ad: true` in the front matter. The slot then shows "Ad" and
      "From the maker of Zettelblock" ("Anzeige", "Vom Anbieter von
      Zettelblock"). The image, the text and the link ship with the app,
      which means no network, no remote image, and no tracking, and the app
      shows no promo whose `button_url` has a tracking parameter (`utm_*`,
      `gclid`, `fbclid` and the like).
    - A build check: a Vitest test runs `promoProblems` on the promo files
      of the build, and a missing text or label, an address that is not
      plain https, a tracking parameter, or an image that is not WebP or
      SVG, or not in the bundled folders, fails the test with the reason.
    - The notes come from one file for each version and language,
      `publishing/release-notes/<version>.<en|de>.md`, and the build puts
      them into the app, so the card needs no network. A file has front
      matter (`version`, `date`, `privacy_changed`, `privacy_line`), then 3
      to 5 bullets, each with a bold title. The card renders the markdown
      that the format allows (bold, inline code, and `https://` links, where
      a link opens in the browser), while anything else shows as text, and
      the card builds DOM nodes, never HTML. A missing German file falls
      back to English, and a build without notes for its version shows no
      card.
    - The Shell says when a start is the first after an update:
      `host.updatedFrom` (section 19.4) is the version that ran before, and it
      is null after an install and on all other starts. As a result, the first
      start after an install shows no card (the first-start card handles that
      start).
    - **The privacy note.** If the privacy notice changed
      (`privacy_changed: true`), the notes start with a box that shows
      `privacy_line`.
      - **In the modal.** The box is framed and has its own heading "The
        privacy notice changed" (German "Der Datenschutzhinweis hat sich
        geändert"). It sits at the top of the notes, first in the tab and
        screen reader order, with no promo styling in it. In the whole card
        the order is the title row with the × on its right, the box at the
        full width of the card, the highlights, and "All changes". The box
        has round corners (the inner box radius, `--radius-m`) and a 1 px
        border in the accent colour of the theme on all four sides.
      - **The link.** Under the text, on its own line and aligned left, sits
        the "Privacy notice" link, and the link of `privacy_line` moves
        there. A line without a link gets the privacy page in the UI
        language.
      - **Alone.** The note also shows when the setting `whatsNew` (section
        11.6) is off, and on the next starts. Then it is a plain card with no
        inner box: the title row "The privacy notice changed" (the catalogue
        sentence without its full stop) with the × on its right, then
        `privacy_line` at the full width, then the link. About, What's new
        shows it again.
    - **Until the user acts.** The note shows on every start until the user
      acts on it once with a click on the "Privacy notice" link or on the ×
      of the card (Esc in the card is the key for that ×), and one click is
      enough. Closing the app or the window without such a click sets
      nothing, so the next start shows the note again.
      - **Storage.** After the click, the page calls `privacyNoticeSeen`
        (section 19.4) with the version of the note, and the Shell sends it as
        `host.privacyNoticeSeen` from then on. On an install, the Shell sets
        it to the installed version, so a new user sees no note. The call is
        page-only, so no control method and no agent can dismiss the note.
      - **Which note.** The card shows the newest note with
        `privacy_changed` after that version, up to the running version, so
        an update over several versions still shows a change from a version
        between them (the build has the notes of all versions). With more
        than one such note, the box adds "Earlier changes are in the change
        log of the privacy notice.", a link to that log (`/privacy/#changes`,
        German `/de/datenschutz/#changes`).
      - **Without the stored version.** A Shell without `privacyNoticeSeen`
        counts from `updatedFrom` instead, so it still finds a change in a
        skipped version, but it shows the note only once, on the first start
        after the update.
    - The update area of Settings (Updates) shows the notes of a new version
      from `latest.json` (section 18.8), using `notesDe` of `updateState`
      (section 19.4) in German and `notes` (English) otherwise. An installed
      copy reads them there rather than from its own embedded files, because
      they belong to the next version.
    - The small card of the privacy note alone is never modal and never
      takes the focus, but F6 reaches it (section 19.2), and the × or Esc closes
      it. What's new waits while the first-start card shows, and it shows
      once per start.
    - Settings, Updates has the switch "Show what's new after an update"
      (on by default), and About, What's new shows the card again, also
      with the switch off.

### 19.6 Dialogs and menus

- **Native** (Shell): Open, Save As, the folder picker.
- **Web dialogs** (one component, 8 px corners, focus trap, Esc cancels):
  the question when a tab with an unsaved untitled document closes ("Save",
  "Don't save", "Cancel") and plain messages (an error that the Shell
  reports). The window close and a quit ask nothing, because the tabs and
  their text come back (section 3.2). A dialog is as
  wide as its buttons row or its text, at least 320 px and at most 486 px,
  and a long name wraps inside it.
- **Context menus.** One web menu component serves the tab menu, the table menu
  (section 12.1), and the editor menu (Cut, Copy, Paste with `clipboardRead`,
  and the spelling items of section 16.4), on all platforms (section 18.3.8).
  - The editor menu starts at the top with Undo and Redo of the own edits
    (Ctrl+Z and Ctrl+Y, or Cmd+Z and Cmd+Shift+Z on macOS), which are off when
    there is nothing to take back and are separate from Undo agent change.
    Below them come Cut, Copy, and Paste, then Paste as plain text
    (`pastePlainText`, section 13.1) and Copy as rich text (markdown only, with
    a selection). On a link the menu adds Open link, Copy link address, Edit
    link (the link popup in its edit form), and Remove link (which keeps the
    text). Find selection opens Find with the selected text and then goes to
    the next match, while an open bar keeps its mode. In a markdown view the
    Format and Insert submenus follow, and Select all and the agent items come
    last.
  - The link items act on the link under the pointer, also without a
    selection.
  - Copy as rich text puts two formats on the clipboard: HTML (bold,
    italic, strikethrough, highlight, code, links, lists, task lists,
    quotes, code blocks, rules, tables, in `web/src/md/html.ts`) and the
    markdown as plain text, so a paste into an email or a word processor
    keeps the formats while a paste into a plain text place keeps the
    markdown. The HTML escapes all text, and a link keeps only an http,
    https, mailto, or relative address.
  - Paste (Ctrl+V and the menu item) converts formatted text into
    markdown (`web/src/md/fromhtml.ts`, `web/src/md/paste.ts`): HTML from
    a web page, an email, or a word processor gives bold, italic,
    strikethrough, highlight, links, lists (nested, task lists), headings,
    quotes, inline code, code blocks with their language, rules, and simple
    tables. A table with merged cells becomes plain rows, and anything else
    becomes plain text. Because Google Docs and Word mark bold and italic
    with styles, the converter reads those styles.
  - The HTML goes into an inert document (DOMParser runs no script and
    loads no image), where scripts, styles, forms, and media go and no
    attribute survives except a link address (absolute http, https, or
    mailto, but a relative link stays as text) and an image source (http or
    https, but an image from a data blob becomes its alt text). Plain text
    gets a backslash before markdown syntax, so that it stays text.
  - HTML without formatting (code copied from a code editor: coloured spans
    only) gives the plain text of the clipboard, so code gets no
    backslashes. A plain text view and a table cell keep the plain paste,
    and each paste is one undo step.
  - The menu item reads the text and the HTML of the clipboard through the
    Shell (`clipboardRead`, section 19.4) on Windows, macOS, and Linux, and
    Ctrl+V has the HTML on every platform. Without the Shell, the page
    reads the HTML itself where the browser lets it.
  - Paste as plain text (Ctrl+Shift+V) inserts only the text of the
    clipboard.
  - Some programs put only HTML on the clipboard, and in that case the menu
    item in a plain text view and Paste as plain text both insert the plain
    text of the HTML (`htmlToPlainText`): a block or a line break ends a
    line, the cells of a row get a tab, and no script or style text stays.
  - Insert puts a table, a link (the link popup), a horizontal rule, or a
    code block at the cursor, on its own lines.
  - In a markdown view, the editor menu has a "Format" submenu with the 17
    format actions of section 5 and their chords (section 13.1), in three
    groups (inline and Link…, headings and Normal text, lists and Quote).
  - The menu has one submenu level. Right arrow, Enter, a click, or the
    pointer opens the submenu, and Left arrow or Esc closes it and gives
    the focus back to its item.

### 19.7 Test page and tests

- The harness plays the Shell for all of section 19.4 with a platform switch
  (Windows, macOS, Linux custom, Linux system title bar), fake
  `windowState` changes (maximized, focused, button layouts), fake dialogs,
  and a list of every UI decision with a Show button. It also
  has an OS and desktop switch (the leaf rules, the controls) and fake
  update states (each state of `updateState`, with and without
  `canInstall`, and the first-start bar).
- The test page plays the host through
  `web/src/fakebridge.ts`, which installs
  `window.chrome.webview` and delivers like the app: each message to the page
  in its own task and in order, a structured clone in both directions, and a
  page message to the fake host at once. Its sends take the types of
  `web/src/protocol.ts`, so a fake Shell cannot send a field that the page
  does not read under another name.
- The test page is split by job. `web/harness/env.ts` reads what the page
  takes from its URL (the Shell it plays, the platform preset, the sample
  paths), and `web/harness/kit.ts` holds the helpers that every check uses
  (`$`, `wait`, `until`). The fake Shell lives in `web/harness/shell/`:
  `state.ts` holds what it knows, with a setter for each value that another
  module replaces, and the other modules send messages, keep the tabs and
  panes, check the settings, play the window and answer `shellCall`. It asks
  the side panel to draw again through the hooks of `shell/redraw.ts`, so no
  Shell module imports the panel, which stays in `web/harness/harness.ts`.
- Each check group has its own file in `web/harness/checks/`: an async
  function that returns its PASS and FAIL lines. A new group gets a file
  there and an entry in the `CHECKS` record of `web/harness/checks/index.ts`,
  and joins `EVERY_SHELL` when it is written for every Shell that the page
  plays. `npm run harness` in `web/` runs every group in a
  headless Chrome or Edge (`web/harness/run.mjs`, the browser from
  `web/harness/browser.mjs`), each on a fresh page, and exits 1 on a
  failure. It starts the dev server when none runs, takes `--only`,
  `--shell` (the Shell that the page plays: with a Shell other than the
  Tauri preset it runs the groups written for every Shell, which the page
  names), `--repeat` and `--port` (a second dev server beside the first),
  and runs a
  failing group once more, so that the summary can name a flaky check
  without failing the run. A list in the runner can name a failure that the
  headless browser always shows, with the reason, and it is empty.
- Vitest covers the tab model (order, overflow math), the keymap recorder
  with `cmd`, and the settings form checks.
- The harness takes screenshots of the chrome in light and dark for all
  four themes and for each platform layout, while the Tauri CI screenshots
  (section 18.9) show the real windows.

### 19.8 Web layer rules

**Layers.** The modules of `web/src` form three layers, and each depends only
on the ones below it. `web/src/widgets/` holds parts that know nothing of the
app, the DOM helper and the context menu, and imports only `i18n`. The editor
is every other module outside `web/src/ui/`: the documents, the live preview,
tables, spell check and the save logic. It imports nothing of the window UI in
`web/src/ui/`, which may import any layer, and `main.ts` joins them. Rules:

- A document gets what it needs from the page as a `DocHost` (`doc.ts`): the
  view options, read each time so that a settings change reaches every open
  document, the write acknowledgements of the Shell, the callbacks of the edit
  bar, and the extensions of the window UI for each view.
- A document keeps two parts in their own modules, and each reads the document
  only through an interface of its own: the edit bar of section 3.5
  (`EditBar` in `editbar.ts`, through `EditBarHost`) and the report of its view
  state to the Shell of section 15 (`ViewStateReporter` in
  `viewstate-reporter.ts`, through `ViewStateSource`). The document decides
  what the bar shows and answers its buttons, and it owns the order of its top
  panels.
- Those extensions include the format toolbar and the `editorUi` facet
  (`web/src/editor-ui.ts`), through which the editor opens the editor menu,
  adds its items to the spelling menu, opens the spell check settings and
  hides the toolbar. A view without it, such as one in a test, has no menu.
- A table cell editor has its own extensions, so the table passes the
  document context and `editorUi` of its own view to each markdown cell
  (`forwardedToCell` in `md/table-cell-editor.ts`). A CSV cell gets neither.
- `web/test/layers.test.ts` holds these rules, and it also checks that no
  module of `web/src` imports a file outside `web/src`, such as the test page
  or the tests.

**Transport.** `web/src/shell.ts` holds the calls,
`web/src/ui/state.ts` the parsers and the tab model, and
`web/src/ui/store.ts` the live state, while the test page plays the Shell
for all methods of section 19.4 (section 19.7). The store parses the settings
once when they arrive (`readSettings` of `web/src/ui/settings/model.ts`), and
again when `host` names the platform, because the default chords depend on
it, so every part reads typed settings. A change goes to the Shell as a typed
`SettingsPatch`. Rules:

- `callId` is a number, which the Shell sends back unchanged.
- Only a Shell that sends `host` takes `shellCall`, so a call before `host`
  fails at once with the code `no-shell`.
- A call fails after 30 s without a reply, but the native dialogs
  (`openDialog`, `saveDialog`, `folderDialog`) have no time limit.
- `windowState` can carry only the changed fields, and a field with a
  wrong value keeps its last value.
- When `tabOrder` gives a new `activeTabId`, the Shell shows that tab with
  `show` (section 6) and sends `tabState`, as for `focusTab`.
- Until the Shell answers a `tabOrder`, each `tabState` keeps the page's
  order of the reported tabs, in each pane, and its active tab, because a
  state sent before the Shell read the order would put the old one back. New
  tabs, closed tabs and the TabInfo of each tab still apply. A change of the
  order or the active tab from elsewhere in that time shows with the next
  `tabState`.
- The page root gets `data-platform`, `data-title-bar`, and the flags
  `data-maximized`, `data-fullscreen`, `data-tiled`, and `data-unfocused`
  for the CSS of the chrome row.
- The path form follows `host.platform` (section 19.9), with backslashes on
  Windows and forward slashes on macOS and Linux.

**Chrome row.** The chrome row is in `web/src/ui/`:
`chrome.ts` (the row), `tabstrip.ts`, `controls.ts`, the rules in
`chromemodel.ts`, and the leaf in `leaf.ts`, with the menus of
`web/src/widgets/menu.ts`. Rules:

- The row shows after the first `windowState`, so a host that sends no
  `windowState` keeps its own tab strip.
- A click on a tab, a drag (from 4 px), Ctrl+Tab, Ctrl+Shift+Tab, and
  Ctrl+1 to Ctrl+9 change the order or the active tab in the web layer and
  send `tabOrder`. With the chrome row the web layer also owns the settings
  chord, while the other chords stay `shortcut`.
- The page calls `closeTab`, `closeOtherTabs`, `revealInFolder`,
  `setViewMode`, `rename` (a name only), and `new` (no path), and the
  Shell refuses path parameters from the page.
- A press on the empty drag area sends `startDrag` at once, and a
  double-click sends maximize or restore, minimize, or `showMenu` after
  `windowState.doubleClick`. A mouse press starts on `mousedown`, and touch
  and pen on `pointerdown` (`windowPress` in `web/src/ui/chrome.ts`, also
  for the edge zones). The press's default goes, so it selects no text and
  moves no focus, and `mousedown` fires for every press, also where the web
  view missed the release of the press before. On Linux the Shell gives the
  web view that release when the window manager takes the pointer for the
  move or the resize (section 18.3.8). A right-click shows the web menu of the
  title bar (section 19.2), and the page sends `showMenu` only for the
  double-click setting "menu".
- The edge zones of section 19.3 show only on Linux with the custom title bar,
  `edgeResize`, and a window that is not maximized, tiled, or full screen.
- Rename starts with a double-click on the title or with F2 and selects
  the name without its extension, and a Shell error shows under the tab
  for 4 s.
- Keyboard: the tabs are a `tablist` with one focusable tab, in which
  Left, Right, Home, and End move and activate, F2 renames, and the menu
  key or Shift+F10 opens the tab menu.

**Updates and licences.** The updates UI and the licences view are
in `web/src/ui/firststart.ts`, `web/src/ui/md.ts`, and the Updates and
About sections of Settings (`settings/updates.ts`, `settings/about.ts`).
Rules:

- The first-start card shows while `updateMode` is null. A Shell without
  an updater sends no `updateMode`, so the card does not show with that
  Shell, and when a Shell sends `host` but no settings, the page calls
  `getSettings` once.
- Automatic is preselected (Notify on a copy that cannot install), and
  Confirm sends `updateSettings` with the choice. The card draws again when
  an `updateState` arrives after it, and a choice the user made stays.
  The Shell sends `updateState` before the settings at start, so the card's
  first drawing already knows `canInstall`. The close button and Esc set nothing, the card stays away until
  the next start, and it does not take the focus.
- The card floats at the bottom right of the window and takes no row of
  the layout.
- The markdown view (`md.ts`) shows the release notes and the third-party
  licences. It parses with `@lezer/markdown` (GFM) and builds text nodes
  only, so HTML in the text shows as text, an image shows its alt text,
  and a link has no href. Only https links open, through `openExternal`,
  and so the view contacts no server (section 18.8).
- The licences view keeps its scroll place when the popup draws again.
- The Shell sends `updateState` and answers `updateCommand`, the page
  shows each state, and the harness plays all of them.

**Dialogs, menus, and `cmd`.** The dialogs, the shared menu, the editor
menu, and the `cmd` modifier are in `web/src/ui/` (`dialog.ts`,
`dialogmodel.ts`, `editmenu.ts`), `web/src/widgets/menu.ts` and
`web/src/keys.ts`. Rules:

- Dialogs: the Shell sends `dialog` (section 19.4). The main answer, which has
  the focus, is first on Windows and last on macOS and Linux, and Esc gives the
  cancel choice. While a dialog is open no key reaches the page behind it, and
  a dialog can open above the Settings popup.
- One menu component (`web/src/widgets/menu.ts`) serves the tab menu, the
  table menu (section 12.1), the spelling menu (section 16.4), and the editor
  menu, and its groups of choices (View as, Align) are radio items.
- The editor menu (Cut, Copy, Paste, Select all) shows only with the
  chrome row. Paste reads the clipboard with `clipboardRead` in the Tauri
  shell, because WebKit asks the user for each read by the page.
- `cmd`: when `host` says macOS, the Command key is the modifier `cmd`
  (the order is ctrl, cmd, alt, shift). The defaults use `cmd` where
  Windows uses `ctrl`, except Ctrl+Tab and Ctrl+Shift+Tab, and Cmd+1 to
  Cmd+9 go to a tab. With Option down, a letter or a digit comes from
  `KeyboardEvent.code`, and the settings show Cmd and Option.

**Keyboard, focus, and screenshots.**

- Keys: F6 and Shift+F6 move between the regions (`ui/regions.ts`, with a
  Vitest file), Esc goes back to the editor, and + and the cog are in the
  Tab order (section 19.2 Keyboard).
- When the row draws again, it gives the focus back to the same control.
- The test page has the group "Keyboard and focus (19.2)" with
  `focusCheck`, which passes on all six platform presets. Without the
  chrome row, it checks only that F6 keeps the focus in the editor.
- Screenshots: `scripts/harness-screenshots.mjs` takes the chrome row of
  each platform preset in the four themes, light and dark (48 shots), from
  the test page in headless Chrome and writes them with a gallery to
  `web/harness/screenshots/`, a local folder that git ignores, so the
  shots stay on the machine that made them. The Tauri CI screenshots
  (section 18.9) show the real windows.
- Vitest covers the tab model, the `cmd` recorder, and the settings form
  checks.

**Settings popup.** The code is in `web/src/ui/settings/`. `modal.ts` is
the popup, and `sections.ts` maps each section to the file that draws it
(`appearance.ts`, `editor.ts`, `spell.ts`, `files.ts`, `agents.ts`,
`permissions.ts`, `keyboard.ts`, `updates.ts`, `about.ts`). The sections
share the rows and controls of `parts.ts`, and `context.ts` holds what a
section gets to draw itself, with the typed UI state of the open popup.
`model.ts` holds the settings model and its tables. Rules:

- The popup sends each change with `updateSettings` and shows the reply.
  A Shell error shows under its row, and a wrong field changes nothing
  (section 11.6).
- While the popup is open, the rest of the page is inert and the popup
  takes all keys: Esc (first it cancels the recorder, a conflict, or the
  licences view), the settings chord, and Tab and Shift+Tab inside the
  dialog.
- The page renders documents, so it gets no method that takes a file path.
  When the web layer needs a path, the Shell asks through a native dialog,
  and a tab closes only on the user's own action (`closeTab` from the tab
  strip or a key).
- `folderDialog` probes `defaultPath` only when it is a local drive path,
  never a UNC or device path, because Windows would contact that server
  and send NTLM credentials. For the same reason, `updateSettings` from
  the page takes a `newSheet.folder` only on a drive letter (Ctrl+N writes
  there), so a network share needs a mapped drive letter. Agents keep the
  rule of section 11.6.
- `openExternal` opens https links and `ms-settings:regionlanguage` only.
- `agentConnect` writes or removes the skill file only (section 8.1) and runs no
  other program.
- Without an updater (`updateMode` missing and no `updateState`), the
  Updates section says so and links to zettelblock.app. The popup shows
  `updateMode` as it is: while it is null, no answer is checked, and the
  help text says that Zettelblock does not check for updates and asks
  again at the next start. Only the first-start bar preselects a choice.
  On a copy that cannot install, a stored `automatic` shows as Notify me
  (`shownUpdateMode`), and the popup writes `updateMode` only when the
  user picks another choice.

### 19.9 Default views and path form

- The Files section shows the default view of each file type read-only.
- Paths in the Editor follow `host.platform`, with backslashes on Windows
  and forward slashes on macOS and Linux, and `paths.ts` resolves relative
  image and link paths in this form (section 19.8).

### 19.10 Panes

Terms: a tab is one document, in one pane at a time, and a tab bar is the
row of tabs at the top of a pane. A pane is an area with a tab bar and one
showing document, and the active tab is the last one clicked.

- **Who owns what.** The Shell owns the tree and sends it in `tabState.layout`
  (section 19.4), while the page draws it (`web/src/ui/panes.ts`) and sends the
  moves. `web/src/panes.ts` reads the tree and predicts whether the Shell takes
  a move, so an edge that cannot split never lights up, and the fake Shell of
  the harness uses the same rules. A Shell with no `layout` has one pane with
  all tabs, and reorder goes through `tabOrder`.
- **Limit.** Panes go at most 3 across and 3 down, and a pane is at least
  170 x 110 px. The first and the last pane along the top also need the
  width of the leaf and of the cog and the window buttons, which stay
  outside the bars with their full width while the bars share what is
  left. Dividers stop at the minimums, and a split that would go below
  them is refused.
- **Tab bars.** Panes that touch the top have their tab bars in the title
  row, in one bar for each pane, which starts where its pane starts, and
  lower panes have theirs at their own top. The window buttons follow
  `windowState.buttonLayout.side`, and the cog stays in the last bar. The
  drag area, the double-click, and the title bar menu belong to the bars
  of the title row. With one pane the bars have no box of their own, so
  the row is as it was.
- **The active pane** shows through a slightly brighter label on its
  showing tab, with no accent. A click or the focus in a pane makes it
  active (`paneFocus`), and its showing tab is the focused tab, so a
  control call with no tab lands there, also in a narrow window. Ctrl+Tab
  and Ctrl+1 to Ctrl+9 go over all tabs in order, across panes, which is
  the only keyboard way to a pane that a narrow window hides, while F6
  stays with the active pane.
- **Dividers** drag, also in the title row, and send `paneSizes` on
  release, and a double-click makes that split even. The line in the
  title row has the same x as the line below it.
- **A narrow tab bar.** The selected tab comes into view by the smallest
  distance, also after a resize. An arrow brings the next hidden tab into
  view, and the selected tab may then leave it until it is selected again
  or the bar changes width. A tab is never wider than the room for it: its
  name truncates, and the tab and its close button fit.
- **Drag.** Tabs use pointer events, the same in WebView2 and WebKit, and
  Esc cancels. The outer quarter of a pane body makes a new pane there,
  with a highlight of its place in the accent of the theme (a soft fill
  and a thin outline), while the centre or a tab bar joins that pane. A
  tab bar shows an insertion mark, and an edge that cannot split does not
  light up. The tab menu offers the same moves: Split right, left, up and
  down.
- **Files from outside** use the same zones and the same highlight:
  `fileDrag` and `fileDropPlace` (section 19.4). All files of one drop go to one
  pane, and with no position from the system they open in the active pane.
- **Motion.** The highlight appears at its final size and place, and only
  its opacity changes, in 140 ms. For another zone the old one fades out
  where it is while a new one fades in, and the insertion mark fades the
  same way. With reduced motion there is no fade.
- **Narrow window.** Below 720 px of page width, or when the smallest
  panes do not fit the window, only the active pane shows, and its bar is
  the one in the title row. The other panes keep their layout, so each
  keeps its scroll place, and they return when there is room
  (`panesCollapsed`).
- **Width.** The column width is one setting for all panes, and its
  handles are on the active pane when they have room. The side padding is
  the smaller of 56 px and 10 % of the pane.
- **An agent changes a tab that does not show:** the tab gets an accent
  dot before its name until it shows. The page keeps the dot, and the
  Shell does not send it. The unsaved dot stays at the end of the tab, in
  the colour of the text, so the two never share a place.

### 19.11 Keyboard navigation and screen readers

- **Focus rings only in keyboard navigation.** One mechanism for the whole
  page (`ui/keynav.ts`) decides this: keyboard navigation starts at Tab or
  Shift+Tab, at an arrow key, Home or End on a control (a menu item, a
  tab, a radio button), and at the menu key, and it ends at a pointer
  press. While it is on, `<html>` has the class `zb-keynav`, and only then
  do focus rings show: every `:focus-visible` rule of the app starts with
  `.zb-keynav`. A fallback rule hides the browser's own ring outside the
  mode, and the ring has the highlight colour of the theme. A ring that the
  user did not ask for (after a mouse action) looks like a selection, so a
  mouse user sees none.
- A focus that the app sets itself (a question opens with Save focused, a
  menu opens with its first item, Settings opens) stays where the app puts
  it, with no ring until the user presses Tab, while Enter, Esc and the
  arrow keys work as usual.
- Tab in an editor text box indents, and in a table cell it goes to the
  next cell. That is typing, not navigation, so the mode stays off.
- A text field shows where typing goes by its own border, which takes the
  highlight colour when the field has the focus. So a click gives it that
  border and no ring, and keyboard navigation adds the ring, as for every
  control.
- `keynavCheck` checks the unsaved-close question by Ctrl+W and by the
  close button (no ring), Tab (ring), a click (no ring), a right-click
  menu, Settings, the search field of Settings in light and dark (a click
  gives its border and no ring, Tab adds the ring), the tab strip and
  table cells, and it scans all style rules for a ring outside
  `.zb-keynav`.
- **Names.** The editor text box is named by the file name, or "Untitled",
  and a tab is named by its title (`aria-labelledby`), not by all its
  text. A task checkbox is named by its task, each menu has its own name,
  and `web/harness/axcheck.mjs` checks them (the accessibility tree over
  CDP).
- **What is read out.** One polite live region (`web/src/announce.ts`) does the
  reading. A burst of agent writes to a file is read out once ("An agent
  changed notes.md"), because a new note comes only after `ROUND_GAP_MS`
  without an agent write. Saves and disk changes are not read out: a save
  comes about 300 ms after each pause in typing, and a note for each one
  would interrupt the user. A note of the edit bar (for example a merge
  that could not take in all disk changes) is read out once, but the edit
  bar itself is not a live region, because it is drawn again at each
  write. `announceCheck` checks this.

## 20. UI language

Zettelblock has an English and a German UI.

### 20.1 Catalogues

- The catalogues are `publishing/copy/i18n/en.json` and `de.json` (flat
  JSON, key to text, the same keys in both). English is the source
  language, and its text is the text of the code, word for word.
- Keys are `area.file.slug`, where the area is `settings`, `ui`, `editor`,
  `spell`, or `native` (the Rust shell) and the slug is the first words of
  the English text. A key stays when its English text changes.
- Placeholders are named (`{name}`), and a plural has one key for each
  form, `<key>.one` and `<key>.other`.
- The web build reads the catalogue files (Vite `import.meta.glob`,
  `server.fs.allow` in `vite.config.ts`), and the Rust shell reads the
  same files for the `native` keys, so there is no copy.

### 20.2 Language

- The setting `language` (section 11.6) is `system` (default), `en`, or `de`,
  and Settings, Appearance has the row "Language" with System, English, and
  Deutsch. Each language keeps its own name in every UI language.
- `system` takes the language of the system from `locale` in the `host` message
  (section 19.4), or else from `navigator.language`, and a system language
  without a catalogue gives English.
- Times and dates (the edit bar, the History list, the close check, the last
  update check) take the system's locale from `host` when its language is the
  UI language, so they keep the system's regional format, and else the UI
  language, so they read as the sentence around them does (`formatLocale` in
  `web/src/i18n`). The clock has 12 hours with AM and PM when the UI language
  is English and the system's region is an English one (any `en` tag) or not
  known, and 24 hours in every other case (`hourCycle`). So an English UI shows
  09:30 AM on `en-US` and 09:30 am on `en-GB`, as each region writes it, and
  09:30 on `de-DE`, while a German UI shows 09:30 on any system.
- A change of the language redraws the Settings popup and the tab strip
  at once, while menus and dialogs build their texts when they open.

### 20.3 The code

- `web/src/i18n/index.ts`: `t(key, values)` gives the text in the UI
  language with its placeholders filled, and `tn(key, count, values)`
  picks the plural form with `Intl.PluralRules`. A key that the UI
  language does not have shows English, and a key that no catalogue has
  shows the key itself and a console warning.
- The code reads every UI text with `t()` where it draws it. A table that
  the code builds once at load (the shortcut labels, the permission labels,
  the section names) holds a getter (`get label() { return t(key); }`), so
  the text follows the language. Values that are also ids (the permission
  groups `Read`, `Edit`) stay English, and their catalogue key is a separate
  map (`AGENT_GROUP_KEYS`). Parts that are built once (the frame of the
  Settings popup, the tab strip arrows, the format toolbar) set their
  texts again after a language change.
- The Settings search reads the keywords of a row (`settings.search.*`) in
  the UI language and in English.
- Key names on Windows and Linux come from the catalogue (`keys.ctrl`, for
  example "Strg" in German), while macOS keeps its own key names. The
  stored chords stay `ctrl+shift+t` (section 13.2).
- An error of the Shell that a user can see is built from its catalogue key
  (`i18n::keyed_error`). Its message is the English text of the key, which
  agents and the log get, and the error keeps the key and its values, so the
  page and the Shell's dialogs show the text of the key in the UI language
  (`i18n::localize_error`). An error without a key shows its message as it is,
  in every language. A test of the app (`catalog_guard`) reads the `native.*`
  texts of the English catalogue and fails when the code of the app or of
  `zettelblock-core` writes one of them as a literal outside comments and
  tests, so an error cannot lose its key unseen. It looks at parts of two words
  or more, since a single word is a label, and it leaves out the file type
  names, whose English defaults their own test compares with the catalogue.
- What stays English: zblock (its help, output, and errors), the skill,
  the MCP tool descriptions, the refusal texts that agents pass on, the
  logs, the settings.json keys, and THIRD_PARTY_NOTICES.

### 20.4 Checks

- Vitest (`web/test/i18n.test.ts`) checks the language choice, the
  placeholders, the fallback, and for the catalogues the same keys, the same
  placeholders for each key, no empty text, no em-dash or en-dash, and an
  `.other` for each `.one`. It lists the German texts over 140 % of the
  English length for the layout check, and it also reads every `t()` call
  in `web/src` and checks that the key is in `en.json` and that the call
  fills the placeholders of the text.
- The harness check `germanCheck` switches to German and opens every
  Settings section, the tab row, the editor menu with its Format submenu,
  the edit bar after an agent edit, the History list, Find and replace,
  the format toolbar, the link popup, the table menu, the tab menu, the web
  dialogs (unsaved close, failed save, and the quit question, which the page
  can show although the Shell does not send it), and the first-start
  card. It fails on an English text (or control name) that has a German
  text in the catalogue, and on a control or placeholder whose German text
  does not fit, and it runs on the Windows, macOS, and Linux presets and in
  a small window (900 x 650).
- No text is cut off: a menu label that is too long wraps to a second line
  (menus are up to 440 px wide), and a long placeholder gets a short key
  (the Settings search shows "Suchen", and its name for screen readers
  says all).
- On macOS the key names Cmd, Option, and Ctrl stay as the keys show them,
  while Shift and the other keys follow the UI language.
