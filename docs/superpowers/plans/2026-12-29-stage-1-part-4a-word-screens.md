# Stage 1, Part 4a: Word Import and Word Export Screens Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An admin sends a Word file, checks what was found in it, and brings it into the outline with real sources and footnotes; and any writer can get the book, or some chapters, as a Word file.

**Architecture:** The file is sent in small pieces, kept unchanged, and read by the worker with `clcbook.word.reader`. What it found, with a proposal for every footnote, is stored beside the import and never changed; what the person decides is stored apart, one row for each answer. Bringing in puts both together and makes all pieces in one step of the outline. The Word export is another layout of the exports that are there: same list, same worker, same checks.

**Tech Stack:** That of parts 1 to 3. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-27-clc-book-platform-design.md`: "Bringing in your Word file", "Word files", "Export", "What it keeps".

## Global Constraints

- The Global Constraints of parts 1, 2, 3b and 3c hold: tests first, widths 390, 820 and 1280, 44-pixel targets, three schemes, nothing by color alone, no style attributes, the CSP unchanged, errors as `{"error": code}` with plain words in `web/src/messages.ts`, request bodies that forbid unknown keys, no text of the book in logs or errors.
- The repository is public. Everything in code, tests, pictures, and commit texts is made up. Nobody but the coordinator of this plan opens the manuscript, and nothing in it is described here.
- A word in the file is never lost without the screen saying so. Until a person confirms a footnote it is stored exactly as typed, with `unsure` true.
- The importer changes nothing in the outline or the sources before "Bring it in" is pressed.
- Only an admin may import. Whoever may make a PDF may make a Word file.
- `web/src/writing/`, `Write.tsx` and `Outline.tsx` are not touched. `server/clcbook/writing/outline.py` gets the two methods in Task 3 and nothing else.
- Migrations are named, not numbered, until the pull request is opened: `imports` (Task 1) and `word_exports` (Task 5). Each may be run again after stopping half way, and refuses a downgrade that would discard something, as `0005_exports.py` does.
- Words on screen: "Bring in a Word file", "Source", "Footnote", "Come back". Never "parse", "match score", "node", "job", or "blob".

## Review Focus

1. **The connection drops in the middle of sending.** The screen goes on from where it was when it is back, and the kept file is byte for byte the one that was sent. (Task 1)
2. **A file that is not a Word file, is an old .doc, has a password, or is damaged.** Plain words say which, and another can be sent at once. (Tasks 1 and 4)
3. **A footnote whose proposal would drop words** such as a remark after the citation. It is never in the group "matched", and the words that would go are shown. (Task 2)
4. **"Bring it in" is pressed twice, or the answer is lost.** The book is there once. (Task 3)
5. **It is taken out after somebody wrote in a brought-in chapter.** That chapter stays, and is named. (Task 3)

## Decisions

- **In pieces of at most 1,000,000 bytes**, so that the limits of nginx and of the server stay as they are and Cloudflare's does not matter. A file may have 100 MB.
- **The original is kept for good** as `DATA_DIR/imports/<sha256>.docx`, and its pictures as `DATA_DIR/pictures/<sha256>.<ext>`. Nothing deletes them. An import that is discarded is only hidden.
- **What a text cannot hold yet** (pictures, index marks, "see page" links) stays in `imports.found` with its exact place. So that the places stay true whatever is written later, each piece begins with a named version "From the Word file", which nothing thins out; a later part maps places from that version to the text of the day. The screen says so in plain words.
- **One source for each footnote.** A note that seems to cite two is proposed as not matched and keeps its words; the editor can hold several.
- **Answers carry over.** When another file is sent, a footnote or bibliography entry with the same words takes the answer it had.
- **Sources stay when an import is taken out.** They are entries of the library by then. Bringing in again finds them by their `made_key` and makes no second one.
- **A Word file follows the book layout**: page size, margins, and the nearest font that Word has everywhere (Georgia for "open", Garamond for "old_style", Cambria for "modern"). It holds what a PDF of the same choice holds. "Source needed" is printed as in the editing draft; private marks never are.

---

### Task 1: Sending, keeping, and reading a file

**Files:**
- Create: `server/clcbook/transfer/{__init__,files,store,reading_job,saved,routes}.py`, `server/migrations/versions/<n>_imports.py`
- Modify: `models.py`, `app.py`, `exports/worker.py` (`HANDLERS` only)
- Test: `server/tests/unit/test_saved_book.py`, `server/tests/integration/{test_imports,test_imports_migration}.py`

**Interfaces — Produces:**
- Tables. `imports`: `id`, `job_id` (null until all is sent, `SET NULL`), `file_name` String(255), `bytes` BigInteger, `sha256` BINARY(32) null, `found` LONGBLOB null (gzip of JSON), `created_at`, `created_by`, `brought_in_at` null, `pieces` JSON null, `discarded_at` null. `import_answers`: `import_id` (CASCADE), `kind` String(20), `item` String(40), `value` JSON, `updated_at`, `updated_by`; primary key the first three.
- `saved.dump(book: Book, works: list[Json], proposals: list[Json], pictures: list[str]) -> bytes`, `saved.load(blob: bytes) -> Saved` with `Saved.book: Book`, `.works`, `.proposals`. Pictures come back with `data=b""` and their file name in `Saved.pictures`, in the order of the pieces. `load(dump(x))` equals `x` but for the data.
- `files.append(data_dir, import_id, at, chunk) -> int` (bytes now there), `files.keep(data_dir, import_id) -> bytes` (sha256; atomic rename after fsync), `files.put_picture(data_dir, data, content_type) -> str`.
- `store.current(db) -> Import | None`: the newest not discarded.
- Routes, admin only: `POST /api/imports {file_name, bytes}` → `ImportOut`; `PUT /api/imports/{id}/file?at=N` with raw bytes → `{"received": M}`; `GET /api/imports/current` → `{"import": ImportOut | null}`; `POST /api/imports/{id}/discard`; `GET /api/imports/{id}/pictures/{n}`. `ImportOut`: `id, file_name, bytes, received, state, error, created_at, brought_in_at`, where `state` is `sending | reading | ready | failed | brought_in`.
- The job kind is `word_import`. Its error codes are those of `WordError`, and `no_room`.
- It calls `matching.match(book, known)` of Task 2, imported inside the handler; until that is merged, tests replace it.

- [ ] Tests first. Sending: in order; the same piece twice answers alike and adds nothing; a gap is 409 `wrong_place`; more than was announced, or over 100 MB, is refused; a restart of the server between pieces; the last piece makes exactly one job, also when it is sent twice at once. A second import while one is not discarded and not brought in is 409 `import_exists`; after bringing in it is allowed. Roles 403. Pictures: only PNG, JPEG, and GIF are served, with that type and `nosniff`; any other is 404 `cannot_be_shown`. Names with `../`, control signs, and 300 characters never reach the disk.
- [ ] Reading: a made-up file from `tests/word_files.py` ends as `ready`; each kind of `WordError`; a full disk; the worker stopped half way and begun again keeps one result; discarding while it is read.
- [ ] Migration: upgrade from data of 0005, twice, cut off half way; downgrade refused with rows and allowed with `ALLOW_DATA_LOSS=yes`; models agree.
- [ ] Implement. `uv run --no-sync ruff check && ruff format --check && mypy && pytest` on the files named. Commit.

### Task 2: Recognizing sources

**Files:**
- Create: `server/clcbook/transfer/{citation,matching}.py`
- Test: `server/tests/unit/{test_citation,test_matching}.py`

**Interfaces:**
- Consumes: `clcbook.word.model.Book`, `clcbook.sources.fields.clean`.
- Produces, in `matching.py`:

```python
@dataclass(frozen=True)
class Known:            # a source that is in the library and not removed
    id: int; kind: str; fields: Json

@dataclass(frozen=True)
class Work:             # a source that the file speaks of
    key: str            # 12 of a-z and 0-9: the made_key if it is added
    source_id: int | None   # it is in the library already
    kind: str; fields: Json # passes fields.clean()
    origin: Literal["bibliography", "footnote"]
    words: str          # as typed, where it was first given in full
    sure: bool          # whether its fields were read without a guess

@dataclass(frozen=True)
class Proposal:
    note: str           # the id of the footnote
    piece: int
    group: Literal["matched", "probable", "unmatched", "own_words"]
    work: str | None
    locator: Json | None    # as in a footnote part
    left_over: str      # words that neither the source nor the locator would print

def match(book: Book, known: Sequence[Known]) -> tuple[list[Work], list[Proposal]]
```

- Every footnote with `unsure` has exactly one proposal, in the order of the text. Every bibliography entry has a work.
- [ ] Tests first, with made-up references, for all of these: full notes and entries for a book (one author, two, an editor, an edition, "Smith, Jr., Robert S."), a chapter, a journal, magazine and newspaper article, a website with an accessed date before or after the address, a bare address, a DVD or recording, a sermon or talk, a letter or email with a date, an interview ("Jane Doe Interview"), an issue of a newsletter by its month; the punctuation of people who type by hand: `( accessed`, `,_Title_`, a comma inside the quotation mark or after it, a missing closing sign, curly and straight signs, no space after a comma, empty `( )`.
- [ ] Short notes: "Smith, 45", "Smith, *History*, 45", "“A Talk,” 30:40", a misspelled family name (one letter off or two exchanged) is `probable` and never `matched`; two works by one author with no title in the note is `probable` with the one cited last; two editions of one book are told apart by "2nd Edition" and by year; "Ibid." and "Ibid, 9" take the work of the note before in the same chapter, and are `unmatched` if that has none or is the first.
- [ ] Locators: page, pages, "p.", "pg.", "page", "44-45", roman numerals, a time `2:09`, `01:20:40`, `35:00-47:00` with type `time`.
- [ ] `left_over`: any remark, second citation, second address, or number that would not print. Not empty means not `matched`. "accessed", "p.", "ed." and the like do not count.
- [ ] `own_words`: sentences without a title, an address, or a locator, and notes that only send to a page of this book.
- [ ] A property test: random edits of the examples never raise, and `clean(kind, fields) == fields` for every work. 400 notes in under 2 s.
- [ ] Implement, check as in Task 1. Commit.

### Task 3: Checking, bringing in, and taking out

**Files:**
- Create: `server/clcbook/transfer/{view,answers,bring_in}.py`
- Modify: `transfer/routes.py`; `writing/outline.py` and the words for the two codes in `web/src/writing/` as agreed with the thread that owns them
- Test: `server/tests/integration/test_bring_in.py`, `server/tests/unit/test_answers.py`

**Interfaces — Produces:**
- `Outline.bring_in(pieces: Sequence[Incoming]) -> list[int]`, one step with the code `import`, each piece at the end of its list, status `drafting`, with a version named "From the Word file"; `Outline.take_out(piece_ids: Sequence[int]) -> None`, one step with the code `take_out`. `Incoming(kind, place, title, text)`. Undo works for both as for `add` and `trash`.
- `GET /api/imports/{id}/found` → `pieces` (`index, place, number, title, words, counts, first_words`), `works`, `notes` (`id, piece, number, before, content, proposal`), `signs` (`mark_id, piece, before, was`), `pictures` (`n, piece, caption, credit, can_be_shown, is_sharp`), `doubts`, `left_out`, `kept` (`index_marks`, `links`), and `answers`. `is_sharp` is at least 300 dots for each inch at the size in Word.
- `PUT /api/imports/{id}/answers` with up to 100 of `{kind, item, value | null}`; null takes the answer back. Kinds: `title` (item: piece index; `{"title"}`), `work` (item: key; `{"kind", "fields"}`, `{"same_as": key}` or `{"source_id"}`), `note` (item: note id; `{"as": "words"}` or `{"as": "source", "work", "locator", "suffix"}`), `sign` (item: mark id; `{"keep": false}` removes the mark). Each is checked in full, and refused as 422 `bad_answer`.
- `POST /api/imports/{id}/bring-in` → `{"pieces": [{"id", "title"}]}`; `POST /api/imports/{id}/take-out` → `{"stayed": [{"id", "title"}]}`.

- [ ] Tests first: a note without an answer comes in byte for byte with `unsure` true; `words` the same with `unsure` false; `source` as one source part, whose source is made once however many notes cite it; a work that no confirmed note cites is made only if it is from the bibliography, with `always_listed` true; `same_as` in a chain and in a circle; a source removed from the library meanwhile; answers for something that is not there; Review Focus 4, also with two at once; Review Focus 5; undo of both; taking out and bringing in again; all texts pass `document.check`; nothing stays if it fails half way; an audit entry for each.
- [ ] Carrying over: the second file takes the answers of notes with the same words, in order where words repeat.
- [ ] Implement, check. Commit.

### Task 4: The Import screen

**Files:**
- Create: `web/src/screens/Import.tsx`, `web/src/transfer/{types,server,useImport,sending,Send,Chapters,Works,Notes,Signs,Pictures,Other,BringIn}.ts(x)` with tests, `web/e2e/import.spec.ts`
- Modify: `App.tsx` (route `/import/*`, admin only, loaded when opened), `Settings.tsx` (a link "Bring in a Word file"), `Export.tsx` (a line with the same link), `messages.ts`, `Icon.tsx`, `styles.css` (a section of its own at the end), `docs/install.md` if it names screens

- [ ] Before a file: what will happen in three sentences, one button. While it is sent: how much, "Stop". While it is read: that one can leave the page.
- [ ] Then a list of steps, any of which can be opened, each with how much is left: Chapters, Sources, Footnotes, Places marked ##, Pictures, Also found. "Bring it in" is always there and says what is not confirmed yet; nothing has to be.
- [ ] Sources: each with how it will print in the bibliography, the words it came from, and its footnotes under it; "Change" opens `SourceForm`; "The same as another"; "These footnotes are right" confirms those of the group `matched` at once.
- [ ] Footnotes: three groups and "In your own words", 20 at a time; each with the sentence before it, "As you typed it", "How it will print", and the words that would go; "This is right", "Another source", "Keep my words"; "All on this page are right" only for `matched` and `own_words`. Every answer is saved at once and can be taken back.
- [ ] Also found: doubts in plain words, one sentence for each kind in `word/reader.py`; what was left out; what is kept for later.
- [ ] After: how many chapters, a link to the outline, "Take it out again" with what that means.
- [ ] Tests first: Review Focus 1 and 2; the session ends while sending or checking; keyboard alone; names for screen readers; focus after an item leaves the list; the whole way in a browser with a made-up file, in three widths.
- [ ] Implement, all web checks. Commit.

### Task 5: Word files on the Export screen

**Files:**
- Create: `server/clcbook/exports/word_file.py`, `server/migrations/versions/<n>_word_exports.py`
- Modify: `models.py` (`Layout.WORD = "word"`), `exports/{routes,files,worker,book}.py`, `word/writer.py` (a title page), `web/src/exports/*`, `Export.tsx`, `messages.ts`
- Test: `server/tests/unit/test_word_file.py`, `server/tests/integration/{test_exports,test_word_exports_migration}.py`, `web/e2e/export.spec.ts`

**Interfaces — Produces:** `POST /api/exports` takes `"layout": "word"` with the same `piece_ids` and `only`. The file is `DATA_DIR/exports/<sha256>.docx`, sent as `application/vnd.openxmlformats-officedocument.wordprocessingml.document` under a name that ends in `.docx`. `word_file.make(running: Running) -> None`. `pages` is null.

- [ ] Tests first: the whole book has a title page, contents, parts, chapters with their numbers, and the bibliography; some chapters have none of these but keep their numbers; the bibliography alone; every footnote says word for word what the PDF's says, with its italics; a source needed; a removed source; private marks, notes, and paths are nowhere in the zip; two exports of the same book are the same bytes; what is read back by `word.reader.read` has the same words; the finished file opens in LibreOffice where that is there.
- [ ] Old exports, their files, and the deletion of shared files work as before, and a backup takes `.docx` along. The enum grows without rewriting rows; a downgrade refuses while there is a Word export.
- [ ] Screen: "Editing draft (PDF)" or "Word file", with one line on each: a Word file is a copy, and its page numbers can differ. The button, list, and messages say which it is.
- [ ] Implement, all checks. Commit.

### Task 6: The whole

- [ ] `ops/test/stack.sh` sends a made-up file through nginx, reads it with the worker, brings it in, and makes a Word file of it; the restore test finds the original and a picture again.
- [ ] A review of the whole branch with fresh eyes, on the five lines of Review Focus and the constraints.
- [ ] The coordinator tries the manuscript on this machine only, and writes down counts in private notes, never here.
- [ ] Two pull requests: the import, and the Word export, each with its migration number taken just before.
