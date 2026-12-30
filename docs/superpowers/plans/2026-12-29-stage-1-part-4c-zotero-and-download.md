# Stage 1, Part 4c: Zotero and Full Download Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sources come in from Zotero and go out to it, and an admin downloads everything as one file. With this, stage 1 is complete.

**Architecture:** One module, `sources/zotero.py`, turns CSL JSON into sources and back. The browser reads the chosen file and sends its items in portions, so that no limit of nginx or the server changes. The full download is a third kind of export: same list, same worker, a zip instead of a PDF.

**Tech Stack:** That of parts 1 to 4a. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-27-clc-book-platform-design.md`: "Sources", "What would make this a failure" (the third point), stage 1.

## Global Constraints

- The Global Constraints of parts 1, 2, 3b and 3c hold: tests first, widths 390, 820 and 1280, 44-pixel targets, three schemes, nothing by color alone, no style attributes, the CSP unchanged, errors as `{"error": code}` with plain words in `web/src/messages.ts`, request bodies that forbid unknown keys, no text of the book in logs or errors.
- The repository is public. Everything in code, tests, and commit texts is made up.
- Bringing in never changes a source that is there.
- Migration `0008_full_downloads.py`, after 0007. It may be run again after stopping half way, and refuses a downgrade that would discard something, as `0006_word_exports.py` does.
- In the containers `/tmp` is memory. Nothing as large as the pictures of a book is written there.
- Words on screen: "Bring in sources from Zotero", "Sources for Zotero", "Everything". Never "parse", "JSON" (but for the name of the format in Zotero's own menu, "CSL JSON"), "item type", "job", or "zip archive" (say "one zip file").

## Review Focus

1. **The same file is brought in twice, or the answer to a portion is lost.** Each source is there once. (Tasks 1 and 2)
2. **A file of another kind**: Zotero RDF, BibTeX, RIS, a Word file, an empty list. Plain words say which format to choose in Zotero. (Task 2)
3. **An item with something that a source cannot hold**: a date in words, a year such as "2013" in quotes, a title with `<i>`, a field that is too long, an address without http. What can be kept is kept, and the screen names what cannot. (Task 1)
4. **A picture or Word file that is missing from the drive** when everything is downloaded. The rest is made, and both the list and the file say what is missing. (Task 3)
5. **The download is larger than the room on the drive or in memory.** It ends in the plain words for that, and leaves nothing behind. (Task 3)

## Decisions

- **CSL JSON**, which Zotero itself writes and reads ("CSL JSON" in its list of formats), and whose names of fields ours already are.
- **What comes in from Zotero:** the fields that a source here has, and "Extra" as the private note. Summaries, tags, attached files, and collections stay in Zotero, and the screen says so.
- **Kinds.** In: `book` → book. `thesis`, `report`, `pamphlet`, `document`, and every type not named here → other, with `genre` kept, or, for a type other than `document`, its name in plain words when there is no genre. `chapter`, `entry`, `entry-dictionary`, `entry-encyclopedia`, `paper-conference` → chapter; `article-journal` → journal; `article-magazine` → magazine; `article-newspaper` → newspaper; `personal_communication` → letter; `speech` → sermon; `interview` → interview; `manuscript` → archive; `webpage`, `post`, `post-weblog` → website. Out: the types in `TYPES` of `citations/src/item.ts`; one test holds the two lists together.
- **The key of a source from Zotero is made from what it says**, so the same source is found again, and two alike in one file become one. The number that Zotero gives an item is not used: it is another one in each library.
- **Already here** is a source with that key, or with the same title, first name, and year, letter case and signs aside; without a title, one with the same first name, recipient or interviewer, and whole date; also one that was removed. It is shown and not ticked, and can be ticked.
- **"Everything" is for admins**, as it has the private notes of the sources and the files that were brought in.
- **What it holds:** the book as a Word file; loose pieces and pieces set aside in a second Word file, if there are any; the sources for Zotero, private notes included; every Word file that was brought in, under its own name, and its pictures; and a short text that says what each is, what is missing, and that comments, marks, and earlier versions are in the backups only.

---

### Task 1: Sources to and from CSL JSON, and their routes

**Files:**
- Create: `server/clcbook/sources/zotero.py`
- Modify: `server/clcbook/sources/{routes,store}.py`
- Test: `server/tests/unit/test_zotero.py`, `server/tests/integration/test_sources.py`

**Interfaces — Produces:**
- `zotero.read(item: object) -> Read` with `Read(content: store.Content | None, key: str | None, title: str, left_out: list[str])`. It never raises. `content` is None when nothing could find the source; `title` is then the best name for it, at most 200 characters, or "". `left_out` holds our names of the fields whose value could not be kept (`issued`, `URL`, …), not of those we never keep.
- `zotero.to_items(sources: Iterable[Source]) -> list[Json]`: CSL JSON that Zotero reads, `id` being the number of the source as a string, and the private note as `note`. Removed sources are left out.
- `zotero.written(sources) -> bytes`: the file, UTF-8, indented by a tab as Zotero does.
- `POST /api/sources/zotero` (Writer) `{"items": [object, …]}`, 1 to 200 → `{"found": [{"key", "content": {kind, fields, note, always_listed} | null, "title", "left_out", "there": source id | null}]}`, in the order sent. It changes nothing.
- `POST /api/sources/many` (Writer) `{"sources": [NewSource, …]}`, 1 to 200 → `{"sources": [SourceOut, …]}`, all or none, by `store.add`.
- `GET /api/sources/zotero` (Writer) → the file as a download, `Sources for Zotero, 2026-12-29.json`, `application/json`, `nosniff`, `no-store`.

- [ ] Tests first for `read`: each type of the table and an unknown one; years as text; a range; a season as number and as text; `raw` and `literal` dates; an open date `[[]]`; no such day → the year and month are kept, and the field is named; names with `literal`, with only `family`, with particles, one empty; `<i>`, `<b>`, `<span class="nocase">`, and `<sup>` in titles go and their words stay, while `a < b` stays; new lines become spaces in fields and stay in the note; too long; half a character and a NUL go, their words stay, and the field is named; numbers instead of texts (`"volume": 12`); `event` for `event-title`, and `event-place` equal to `publisher-place` of a book is not kept twice; 101 names; not an object. The same source with its keys in another order and another `id` has the same key.
- [ ] Tests first for `to_items`: each kind; `read(to_items(source))` gives the fields back unchanged for every kind, but for the particles of a name, and a suffix that is no usual one: Zotero reads only `family` and `given`, or `literal`, so particles go out as the beginning of the family name and are not guessed again, and a suffix goes out after a comma in the given name; a year is a number; `season`, `circa`, and a range; the types equal those of `item.ts`, read from that file.
- [ ] Tests first for the routes: roles (reviewer 403, contributor allowed); 0 and 201 entries 422; `there` for the same key, for the same title and year in other letters, for a removed one, and null; two of the same in one request make one source; the same request twice, and at the same moment, makes each once; one bad source in `many` stores none; `GET /zotero` is not taken for a source's number.
- [ ] Implement, run ruff, mypy, and the tests of these files. Commit.

### Task 2: The screen for Zotero

**Files:**
- Create: `web/src/screens/Zotero.tsx`, `web/src/sources/zotero.ts`
- Modify: `web/src/App.tsx`, `web/src/screens/Sources.tsx` (two links), `web/src/sources/server.ts`, `web/src/sources/SourcesProvider.tsx` if the list needs a way to be read again, `web/src/messages.ts`, `web/src/styles.css` (at the end)
- Test: `web/src/screens/Zotero.test.tsx`, `web/src/sources/zotero.test.ts`, `web/e2e/zotero.spec.ts`

**Interfaces:**
- Consumes: the three routes of Task 1.
- Produces: `/sources/zotero` for admins and contributors; `portions(items: unknown[]): unknown[][]`, at most 200 each and at most 900,000 bytes as sent; before that, `abstract`, `keyword`, and every other field that Task 1 never keeps are taken off.

The screen: how to make the file in Zotero, in three short steps (File, then Export Library; the format CSL JSON; Save); a button to choose it; then the list with a tick for each source, its line as the list of sources prints it, "Already in your sources" with a link, and what is left out of it, in words; "Bring in 14 sources"; then what was done, and a link to the sources. The Sources screen links to it, also when it is still empty, and has "Download them for Zotero" when it is not.

- [ ] Tests first: Review Focus 1 and 2; a portion fails half way and "Try again" goes on without a double; an item too large for a portion alone is named and left out; the choice of another file starts anew; ticks by keyboard; "Tick all" and "Tick none"; 1,500 items stay quick to tick; the session ends in between and nothing is lost; focus goes to the heading of what comes next, and it is said to a screen reader.
- [ ] Browser: a file with a dozen made-up sources at three widths, axe, no sideways scroll; bring in, then find one in the list; the download has them again.
- [ ] Implement. `tsc`, eslint, prettier, vitest, and this browser test (after `npm run build`). Commit.

### Task 3: The full download

**Files:**
- Create: `server/migrations/versions/0008_full_downloads.py`, `server/clcbook/exports/everything.py`
- Modify: `models.py` (`Layout.EVERYTHING = "everything"`), `exports/{routes,worker,files,draft}.py`, `exports/book.py` only if the pieces cannot be chosen without it
- Test: `server/tests/unit/test_everything.py`, `server/tests/integration/{test_exports,test_full_downloads_migration}.py`

**Interfaces:**
- Consumes: `zotero.written` of Task 1. Until that is merged in, a function of the same name and signature in the test.
- Produces: `POST /api/exports {"layout": "everything", "piece_ids": null}` for an admin, 403 `not_allowed` for a contributor, 422 with pieces or `only`; the export in the list as any other, with `pages` null; `GET …/file` as `<Title>, everything, <day>.zip`, `application/zip`, for admins only, and a contributor's list leaves it out. New notices for `notices`: `file_missing:<n>` with how many are missing.

In the zip, all names unique, safe on Windows, and UTF-8: `<Title>.docx`, `Loose and set aside.docx`, `Sources for Zotero.json`, `Brought in/<file name>.docx`, `Brought in/<file name>, pictures/01.jpg`, `Read me.txt`.

- [ ] Tests first: what is in it for an empty book, a book without loose pieces, and a full one; an import that was discarded is in it too; two imports with the same name, and two with the same file; names with `../`, `:`, a direction mark, 255 bytes; Review Focus 4 and 5; the zip is made in the folder for unfinished files, which backups leave out, and never in `/tmp`; it is gone after a failure, a stop, and a deletion while it is made; the claim is kept up while it packs for longer than `KEEP_SECONDS`; pictures are stored without packing them again; the same content gives the same bytes; the exports that were there are unchanged.
- [ ] Migration: as for 0006, with rows of each kind.
- [ ] Implement. ruff, mypy, the tests of these files, and `test_worker.py` alone. Commit.

### Task 4: "Everything" on the Export screen, and the guides

**Files:**
- Modify: `web/src/exports/{types,words,useExports,Past}.ts*`, `web/src/screens/Export.tsx`, `web/src/messages.ts`, `docs/install.md`, `README.md`, the roadmap
- Test: `web/src/screens/Export.test.tsx`, `web/src/exports/words.test.ts`, `web/e2e/export.spec.ts`

**Interfaces:** Consumes the export of Task 3.

A part of its own on the Export screen, for admins, under the list of files: "Download everything", what is in it in one short paragraph, and the button "Make one file of everything". It then stands in the same list. It is not among the choices of what to include, as nothing of those counts for it.

- [ ] Tests first: only an admin sees it; it asks about words that are not saved yet, as the others do; the list names it "Everything", without pages; what is missing is said; the message when it is ready names it.
- [ ] Browser: made, downloaded, opened: the names in it, and the book's words in its Word file; three widths, axe.
- [ ] Guides: the migration's name in the list of `docs/install.md`; where Zotero's file comes from; that the full download is no backup. Commit.
