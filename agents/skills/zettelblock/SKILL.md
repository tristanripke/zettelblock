---
name: zettelblock
description: Show and edit markdown, text, and CSV files in Zettelblock, a markdown editor with live preview, while the user watches. Use it to open a file for the user, to edit a file that the user has open in Zettelblock, or to let the user follow your edits live. It works through the zblock command line.
---

# Zettelblock

Zettelblock is a markdown editor with live preview on the computer of the user.
The `zblock` command line controls it. Zettelblock starts by itself when it does
not run. Zettelblock is not a code editor: do not use it for source code.

## When to use it

- The user wants a file in Zettelblock, or a result reads better as a
  document: open the file as a tab with `zblock open`. Do not paste long text
  into the chat.
- The user has a file open in Zettelblock and asks for a change: edit it with
  `zblock`. The cursor of the user, the unsaved text, and the undo history stay.
- The user wants to follow along: open the file first with `--focus`, then
  edit it in small steps.

A file that you open (`zblock open`, `zblock new`) stays in the background:
the tab of the user stays active, and the Zettelblock window stays where it
is. This is right for a file that you open for your own work.

- Add `--focus` when the user asked for that file or wants to follow your
  edits. Its tab becomes the active one, and the window stays where it is.
- Add `--front` only when the user asks in this request to see the file now.
  The tab becomes active and Zettelblock comes in front of other programs. It
  takes the keyboard from the program that the user is in, so never add it on
  your own.

## Commands

A tab is a tab id or a file path. `zblock open`, `zblock new`, and `zblock tabs`
print the tab id of each tab: name it in the commands that follow, also for a
file that waits in the background. Without a tab, a command
uses the focused tab at that moment, the one the user is working in, and it reports
which tab that was. Do not rely on it across steps: the user can click elsewhere.
`zblock set-text` replaces the whole text, so it always needs a tab.
Add `--json` for structured output.

```
zblock open notes.md [--create] [--focus] [--front]
                                                open files as tabs
zblock new [file] [--focus] [--front]           make a new sheet
zblock tabs                                     list the open tabs
zblock panes                                    the panes: the place of each, its tabs,
                                                and the tab it shows
zblock open notes.md --right draft.md [--focus] [--front]
                                                make a pane beside an open tab
                                                (or --left, --above, --below)
zblock open notes.md --with draft.md [--focus] [--front]
                                                join the pane of an open tab
zblock read notes.md                            the text as the editor shows it
zblock outline notes.md                         the headings with line numbers
zblock selection notes.md                       what the user selected
zblock select notes.md 12:1 12:20               select a range (line:column)
zblock scroll notes.md --heading "Results"      or --line 40
zblock save notes.md | close <tab> | focus <tab> | rename <tab> <name>
zblock mode data.csv table                      markdown, plain, or table
zblock settings                                 print the settings
zblock set colors.links blue                    change one setting (see rule 8)
```

## Edits

The text of an edit comes from a file or from stdin, never from an argument.
This keeps quotes, backticks, and backslashes exact on every system.

```
zblock replace notes.md --old old.txt --new new.txt [--all]
zblock insert notes.md --at end --file part.md   (or --at start, cursor, 12:1)
zblock set-text notes.md --file whole.md
```

Write the texts to temporary files first, or pipe one text on stdin
(`--old -`, `--new -`, or no `--file`).

## Panes

A window has up to 3 panes across and 3 down. Each pane has its own tabs and
shows one of them. A file is in one pane only.

- The user names no file: run `zblock panes` once, when the request arrives, to
  find the focused tab. Treat that tab as assigned for the whole task.
- The user assigns a file: keep working in that file.

Either way, name the file (or the tab id of an untitled tab) in every command,
also when the user clicks elsewhere. The focused tab can change while you work.

- You do not know which file: ask one short question that names the options.
- Rearrange panes only when the user tells you to. `--right`, `--left`,
  `--above`, `--below`, and `--with` move a file that is already open.
- A file that you place this way also stays in the background. Name the file
  in the commands that follow, since a command without a tab still goes to the
  tab of the user.

## Rules

1. Read before you edit: `zblock read` gives the current text, also unsaved
   changes.
2. Prefer `replace` with a short, unique old text. The old text must match
   exactly once, or give `--all`. Use `set-text` only for large rewrites.
3. Zettelblock saves by itself about 300 ms after an edit. Do not write the
   same file on disk while you edit it through `zblock`.
4. Text is UTF-8. A BOM goes away and CRLF becomes LF.
5. Do not close tabs or change settings that the user did not ask about.
6. Check the exit code: 0 is success. On an error, zblock prints the reason on
   stderr. Fix the cause, and do not repeat the same call unless the code below
   says so. With `--json`, an error that has a code also prints
   `{"error": {"code": "...", "message": "..."}}` on stdout. Through MCP, the
   tool result carries the same object in `structuredContent`. Act on the code,
   not on the text:
   - `permissionDenied`: see 7.
   - `unknownMethod`: this version of Zettelblock does not know the command.
     Ask the user to update Zettelblock.
   - `noSuchTab`: no tab has this id, or the tab is closed. List the tabs again
     with `zblock tabs`.
   - `fileNotFound`: the file does not exist. Check the path, or create the file.
   - `fileTooLarge`: the file is larger than 50 MB, which Zettelblock does not
     open. Do not try again.
   - `fileNotText`: the file is not a text file that Zettelblock can read. Do
     not try again.
   - `changedOnDisk`: another program changed the file. Read the tab again
     before you edit it.
   - `unsavedText`: the tab has unsaved text and no file. Ask the user to save
     it.
   - `editorTimeout`: the editor did not load or answer in time, so the call
     may have run. Read the tab, then try once more if the change is not there.
   - `tabRequired`: the command replaces the whole text and named no tab.
     Nothing changed. Name the tab by its tab id or file path.

   An error without a code has only its message. Read it and fix the cause.
7. Exit code 3 means the user turned this action off in Zettelblock Settings,
   Agent permissions (stderr names the command). Do not retry it, and do not
   work around it, for example by writing the file on disk instead. Tell the
   user which command is off and ask them to turn it on. Through MCP, the tool
   returns the same text as an error. `zblock settings` lists the actions that
   are off.
8. You cannot change Agent permissions or the update setting, and you cannot
   turn off the highlight of agent changes (`flashSeconds 0`). `zblock set`
   refuses these three, and only the user can change them. You can set the
   highlight to 1, 2, 3 or 5 seconds. Keyboard shortcuts need the Agent
   permission "Change keyboard shortcuts", which is off by default. If the user
   asks you to change one of these, tell them where:
   - Agent permissions: Settings, Agent permissions.
   - The update setting: Settings, Updates.
   - The highlight of agent changes: Settings, Appearance, Advanced.
   - A keyboard shortcut: Settings, Shortcuts. The user can also turn the
     permission on.

<!-- zettelblock-skill: written by Zettelblock. `zblock connect` updates it, and `zblock connect --remove` removes it. -->
