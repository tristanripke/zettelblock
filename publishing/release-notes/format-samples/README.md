# The release-note format

Each version of Zettelblock has one short note in English and one in German. The app shows it under
What's new and in Settings, Updates, and the update feed carries it to installed copies. The app and
the release check read the same files, so the format is strict, and the small files in this folder
show each parser what it must find.

## A notes file

A notes file is named `<version>.<lang>.md`, for example `9.9.9.en.md` and `9.9.9.de.md`, where the
version is the app version exactly as the app reports it (no "v" in front) and the language is `en`
or `de`. Both languages exist for every version. Only version notes start with a digit, so other
files next to them, such as a promo text, are never read as notes.

```markdown
---
version: 9.9.9
date: 2000-01-01
privacy_changed: false
---

- **Short title.** One or two sentences that say what you can do now.
- **Short title.** One or two sentences.
- **Short title.** One or two sentences.
```

The body uses bullets, bold, inline code and `https://` links only. The app shows the version as the
heading, so the body has no heading of its own, and it holds no images, no HTML and no tables.

## The rules

A parser names each rule by its number when a file breaks it. R1 to R10 are errors, and R11 is a
warning.

- **R1, the file.** The file is UTF-8, with LF or CRLF line ends. A byte order mark at the start is
  ignored.
- **R2, the front matter.** The first line is exactly `---`, and the front matter ends at the next
  line that is exactly `---`.
- **R3, its lines.** Each line of the front matter is `key: value`: a lowercase key, a colon, one
  space and the value, which runs to the end of the line. Blank lines are allowed, any other line is
  an error, and so is a key that appears twice.
- **R4, the keys.** The keys are `version`, `date`, `privacy_changed` and `privacy_line`, and no
  others. The first three must be there.
- **R5, the version.** The file name has the form `<version>.<en|de>.md`, and `version` is the
  version of the file name.
- **R6, the date.** `date` is the release date as `YYYY-MM-DD`, or `TBD` while the release day is
  still open.
- **R7, the privacy flag.** `privacy_changed` is exactly `true` or `false`.
- **R8, the privacy line.** When `privacy_changed` is `true`, `privacy_line` is there and not empty.
  When it is `false`, the key is left out, because an empty `privacy_line:` is an error too. The
  parsers check only that, but a good line is one sentence that names the change in plain words and
  ends with a link to the privacy notice, which the app shows in a row of its own.
- **R9, no quotes.** A value is never wrapped in quotes. A value that starts and ends with the same
  straight quote mark (`'` or `"`) is an error, and nothing is stripped. Quote marks inside the
  text are fine.
- **R10, the bullets.** The body holds 3 to 5 bullets. Each starts with `- ` at the start of a line
  and has text after it, and a long bullet continues on lines indented by two or more spaces. Blank
  lines between bullets are fine. Any other line is an error, and that includes `*` or `+`
  bullets, indented bullets and headings.
- **R11, the length.** A body of more than 600 characters in English, or 700 in German, gives a
  warning in the app's check and in the release check. The count covers everything after the
  closing `---`, without the blank lines and spaces at its start and end. A longer body still
  works: it scrolls in the notes box of the app.

## The release check

The release check reads the notes of the version it releases with the same rules, and it asks for
two more things: the date is a real date, not `TBD`, and `version` is the version of the release.
A test build only prints what it finds, and a public release stops on any error.

## The samples

Each `.md` file in this folder is one small note with neutral text, either good or broken in one
way. `cases.json` says what a parser must find in each:

- `read_as`: the file name the parser reads the sample under, because R5 depends on it.
- `valid`: whether rules R1 to R10 pass.
- `release_ok`: whether the release check passes for the version in `release_version`.
- `warnings`: the warnings it expects, by rule.
- `values`: what a valid file holds.
- `rule`: for a broken file, the main rule it breaks, for the reader.

The parser of the app (`web/src/whatsnew.ts`) and the release check
(`shell-tauri/scripts/check-release-notes.mjs`) both run their tests against these samples, so the
two agree on which files are valid, on what a valid file holds and on the warnings. The release
check also tests `release_ok`. A change to a rule changes the samples and `cases.json` in the same
commit. `ok-crlf.md` keeps its CRLF line ends through the `.gitattributes`
file of this folder.
