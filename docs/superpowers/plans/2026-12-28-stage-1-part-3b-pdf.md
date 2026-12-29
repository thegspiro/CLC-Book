# Stage 1, Part 3B: PDF Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Gabriel chooses how his book looks, sees his own pages in each look, and makes an editing draft PDF of the whole book or of some chapters, while he goes on writing.

**Architecture:** The server writes a job into MySQL. A second container, `worker`, runs the same image with another command, takes the job, reads the texts in one moment, and runs Typst in a process of its own. The texts reach Typst as data (JSON), never as Typst code, so nothing that is written in the book can be run. Finished files are stored under `DATA_DIR/exports` by the hash of their contents. The pages shown while choosing a look are small enough to be made by the server at once, with the same templates.

**Tech Stack:** Parts 1 and 2's, plus `typst` 0.15.2 (from the trial) and `fonttools` 4.69.1 (reads which characters a font has: Typst prints an empty box for a missing one and says nothing). `pypdf` 7.4.2 for tests only. No new front-end dependency.

**Spec:** `docs/superpowers/specs/2026-12-27-clc-book-platform-design.md`: "Export", "The three PDF layouts" (editing draft), "Footnotes and bibliography" (Source needed prints as "[source needed]"), "Technical choices"; `docs/decisions/0001-typesetting.md` for what the trial settled.

**Not in this plan, because it needs the source library (part 3A):** footnotes that cite a source, the bibliography, and exporting the bibliography alone. They follow in their own pull request. The print-ready book and reading copy come in stages 5 and 3, Word files in part 4.

## Global Constraints

- The Global Constraints of parts 1 and 2 hold. Above all: tools and versions; colors; widths 390, 820 and 1280; 44-pixel targets; no decorative animation; nothing by color alone; one main button per screen; no `style` attribute; errors as `{"error": code}` with words in `web/src/messages.ts`; plain words on screen (never "job", "worker", "render", or "queue").
- Every reader of a text goes through `document.without_private()`. Marks and planning notes never print.
- Stay out of `server/clcbook/writing/` and `web/src/writing/`. Reading from them is fine.
- The repository is public. Test texts are made up. No real person's name.
- Only admins and contributors make and see PDFs. Only admins change the look, page size, and title of the book. Reviewers get 403.
- `docker compose stop api` stays the only thing to stop before a restore. See Decisions.
- No text, title, or file name of the book is ever logged.
- The migration is called `0004` while building. Its number and `down_revision` are settled just before the pull request.

## Review Focus

1. **The worker is stopped, or the machine restarts, in the middle of a PDF.** It is made after the next start, with nothing to press. One that brings the worker down each time is given up after 3 tries and says so. (Task 1)
2. **A backup is restored while the worker runs.** Nothing has to be stopped but `api`; the worker writes nothing into the restored book. (Tasks 1 and 4)
3. **A text holds Typst's own signs** (`#`, `$`, `*`, `_`, `@`, `<`, `\`, `//`), Hebrew, an emoji, or a word of 300 letters. Every sign prints as it was typed, or is named before the PDF is made. (Tasks 2 and 3)
4. **The book is empty, has an untitled book, a chapter with only a title, or a part with no chapters.** A PDF comes out all the same. (Tasks 2 and 3)
5. **The worker container is not there** (an update without it, or it failed). The screen says so within a minute and what to run, instead of waiting for ever. (Tasks 3 and 5)

## Decisions

- **The lock.** Whenever it touches the database, the worker opens a connection of its own, takes the named lock `clcbook_worker` without waiting, checks `schema_problem()`, does its work in seconds, and disconnects. It holds nothing while Typst runs. A restore takes that lock after `clcbook_server` and keeps it, so the worker stands aside by itself. When it comes back, its job is no longer there or is no longer its own, and the finished file is dropped.
- **Taking a job** sets `state = running`, a random `claim`, `seen_at`, and `tries + 1`, chosen with `FOR UPDATE SKIP LOCKED`. The worker renews `seen_at` every 15 seconds. A running job not seen for 2 minutes is free again. Everything written about a job names its claim, so a worker that was too late changes nothing. When told to stop, it gives the job back with its try.
- **One process per typesetting**, at most 10 minutes, with an environment that has no database settings. A crash, or running out of memory, ends that process and not the worker.
- **What a PDF holds** is read when it is made, in one transaction, so all chapters are of the same moment.
- **Names of looks are stored, not their fonts:** `open` (the sample chapter: Literata, centered openings), `old_style` (EB Garamond, old-style figures, centered, with an ornament), `modern` (Source Serif 4, with Source Sans 3 for headings and running heads, set to the left). On screen: "Plain and open", "Old style", "Clean and modern". The default is `open`, which Gabriel liked.
- **Page sizes** of the printed book: 6 × 9 (the default), 5.5 × 8.5, and 7 × 10 inches. They shape the pages shown for each look. The editing draft is always letter.
- **Footnotes** follow the shape agreed in `parallel-build.md`. Until 3A is there, a note with a `source` part stops the export with `needs_sources`. No text can hold one before then.
- **Fonts** are static files taken from the npm packages `@expo-google-fonts/eb-garamond` 0.4.3, `source-serif-4` 0.4.2, and `source-sans-3` 0.4.2, which are Google Fonts' own under the OFL. Each folder holds its license. Regular, italic, bold, bold italic, and semibold where a look uses it.
- **A Typst warning** about a font stops the export. Any other is logged by its text's first 200 characters only if it comes from Typst itself, and the PDF is kept with the notice `check_pages`.

## File structure

```
server/clcbook/exports/
  jobs.py         the job table: add, take, keep alive, finish, fail, give back
  worker.py       the loop: `clcbook work`
  book.py         reads the outline and texts into what the templates take; the checks
  looks.py        the looks, their fonts, the page sizes, the defaults
  characters.py   which characters a look's fonts lack
  typesetting.py  runs Typst in its own process: a PDF, or pictures of pages
  draft.py        the one kind of job there is: an editing draft
  files.py        finished files under DATA_DIR/exports
  routes.py       the API
server/migrations/versions/0004_exports.py
typeset/book/     draft.typ  pages.typ  text.typ  looks.typ
typeset/fonts/    literata at the top as now; eb-garamond/ source-serif-4/ source-sans-3/
web/src/exports/  types.ts  useExports.ts  WhatToInclude.tsx  Checks.tsx  Past.tsx  BookLayout.tsx
web/src/screens/Export.tsx
```

---

### Task 1: Tables, jobs, and the worker's loop

**Files:** Modify `server/clcbook/models.py`, `locks.py`, `cli.py`; create `0004_exports.py`, `exports/__init__.py`, `exports/jobs.py`, `exports/worker.py`; tests `server/tests/integration/test_exports_migration.py`, `test_jobs.py`, `test_worker.py`, and the tables' names in `test_migrations.py`.

**Produces:**

| Table | Columns |
| --- | --- |
| `jobs` | `id`; `kind` 40; `state` (`waiting`, `running`, `done`, `failed`); `created_at`; `created_by` nullable, set null; `claim` binary(16) nullable; `seen_at` nullable; `tries` default 0; `finished_at` nullable; `error` 64 nullable; index `state, id` |
| `exports` | `id`; `job_id` unique, cascade; `layout` (`draft`); `scope` JSON; `title` 300 (the book's, when asked for); `created_at`; `created_by` nullable, set null; `sha256` binary(32) nullable; `bytes` nullable; `pages` nullable; `notices` JSON nullable |
| `book_layout` | `id` (always 1, no auto-increment); `look` 40; `page_size` 40; `title` 300; `subtitle` 300; `author` 300; `updated_at`; `updated_by` nullable, set null |

```python
# locks.py
WORKER_LOCK = "clcbook_worker"
# jobs.py: each works in the caller's transaction
def add(db: Session, kind: str, user_id: int, now: datetime) -> Job
def take(db: Session, now: datetime) -> Job | None      # also fails those that used up MAX_TRIES = 3, as "gave_up"
def keep(db: Session, job_id: int, claim: bytes, now: datetime) -> bool
def finish(db: Session, job_id: int, claim: bytes, now: datetime) -> bool   # False: no longer its own
def fail(db: Session, job_id: int, claim: bytes, code: str, now: datetime) -> bool
def give_back(db: Session, job_id: int, claim: bytes) -> bool               # tries - 1
# worker.py
class JobFailed(Exception): code: str
class Stopped(Exception)
class Running:                        # what a handler gets
    job_id: int
    def reading(self) -> ContextManager[Session]   # touches the database as the Decisions say; waits while it may not
    def wait(self, process: subprocess.Popen[bytes], seconds: float) -> int  # keeps the job and the health file alive; kills and raises Stopped or JobFailed("took_too_long")
    def finish(self, store: Callable[[Session], None]) -> None               # store() and finish() in one transaction; store is not called if the job is no longer its own
Handlers = Mapping[str, Callable[[Running], None]]
def work(settings: Settings, handlers: Handlers, stop: threading.Event, alive: Path) -> None
```

`clcbook work --check-folders` checks the data folder only, waits for the database, and runs `work()` with `HANDLERS` from `worker.py` (empty until Task 3), looking for a job every 2 seconds. SIGTERM and SIGINT set `stop`. It touches `/tmp/alive` at least every 10 seconds while well. `clcbook work --health` fails if that file is older than 60 seconds. An error in a handler that is not `JobFailed` or `Stopped` fails the job as `server_error` and logs the type and place of the error, not its text.

- [ ] **Step 1:** Failing tests. Migration: upgrade from 0003 with a user, a chapter, a version, and a step keeps them equal; models agree; running it again after stopping between any two tables; downgrade refuses with a row in `exports` or `book_layout`, works with `ALLOW_DATA_LOSS=yes`, and works when both are empty.
- [ ] **Step 2:** Failing tests, jobs: oldest first; two takers at the same moment get two different jobs; one not seen for 2 minutes is taken again and the first claim then changes nothing; the fourth try fails as `gave_up`; give back does not use a try; a job deleted meanwhile makes `keep`, `finish`, and `fail` answer False.
- [ ] **Step 3:** Failing tests, worker: does a job and marks it done; a failure is recorded and the next job is still done; while another connection holds `clcbook_worker`, nothing is taken, no connection stays open, and it goes on by itself afterward; the same while the schema is another version or `restore_unfinished` is there, and while MySQL is away; `stop` during a long process kills it, gives the job back, and returns within 5 seconds; no database connection is open while a process runs; the alive file.
- [ ] **Step 4:** Implement, run, lint, types. Commit: `add jobs and the worker that does them`.

### Task 2: The templates and the looks

**Files:** Create `exports/looks.py`, `characters.py`, `typesetting.py`, `typeset/book/*.typ`, the fonts; modify `server/pyproject.toml`, `uv.lock`; tests `server/tests/unit/test_looks.py`, `test_characters.py`, `test_typesetting.py`.

**Consumes:** nothing of Task 1; no database. `typeset/trial/book.typ` as the model for every measure of the draft, and `pdfread.py` for how to read a PDF back. The trial stays as it is.

**Produces:**

```python
# looks.py
class Look: name: str; fonts: tuple[Path, ...]        # name as stored
LOOKS: Mapping[str, Look]; PAGE_SIZES: Mapping[str, tuple[Decimal, Decimal]]   # "6x9", "5.5x8.5", "7x10", in inches
DEFAULT_LOOK = "open"; DEFAULT_PAGE_SIZE = "6x9"
def typeset_dir() -> Path                              # beside the package in the image (/app/typeset), in the repository in development
# characters.py
def missing(look: str, words: Iterable[str]) -> list[str]   # characters neither font of the look has, each once, in order; not white space, joiners, or variation selectors
# typesetting.py
class TypesettingError(Exception): code: str           # "typesetting_failed"
@dataclass class Typeset: pages: int; notices: list[str]
def start(folder: Path, book: Book, kind: Literal["draft", "pages"]) -> subprocess.Popen[bytes]
def result(folder: Path, code: int) -> Typeset         # raises TypesettingError. The files are folder/book.pdf, or folder/1.png, 2.png
```

`Book` is a `TypedDict` that becomes `book.json`:

```python
{"look": "open", "page_size": "6x9", "date": "December 29, 2026",
 "title": str, "subtitle": str, "author": str,
 "title_page": bool, "contents": bool,
 "pieces": [{"kind": "part" | "chapter" | "page", "number": int | None, "title": str, "blocks": [Block]}]}
Block = {"t": "p", "runs": [Run]} | {"t": "h", "level": 1 | 2, "runs": [Run]} | {"t": "quote", "blocks": [Block]}
      | {"t": "list", "ordered": bool, "items": [[Block]]} | {"t": "break"}
Run = {"t": "text", "s": str, "b": bool, "i": bool} | {"t": "br"} | {"t": "note", "runs": [Run]} | {"t": "needed"}
```

The draft: as the sample in every measure (letter, double-spaced, 1.5-inch sides, line numbers from 1 on each page, "Draft of December 29, 2026" at the top right of every page, footnotes single-spaced from 1 in each piece, one-sided, each piece on a new page), in the fonts and openings of the look. A title page unless `title_page` is false; a contents page listing parts, chapters with numbers, and pages, with page numbers. Sections are not in the contents. `needed` prints `[source needed]`. A scene break prints the look's ornament. `pages` is the same book as it would be printed: `page_size`, single-spaced, facing pages, running heads; it makes PNG pictures at 110 dots per inch of the first two pages of the first piece only.

The child is `python -m clcbook.exports.typesetting FOLDER KIND`, which reads and writes only that folder. The timestamp in the PDF is the given date, so the same book gives the same file.

- [ ] **Step 1:** Failing tests that read the finished PDF: each sign of Review Focus 3 in a title, a heading, a paragraph, a quote, a list, and a note comes back as typed; text that is Typst code (`#read("/etc/passwd")`, `#import "x.typ"`) prints as those letters; bold, italic, both; nested lists to 6 deep keep their numbers; quotes and scene breaks; notes from 1 in each piece, one of 400 words running over pages complete; contents page numbers equal the page where each piece opens; line numbers and the draft date on each page of text; a book of no pieces, a piece of no blocks, an empty title, a title of 300 characters, a word of 300 letters stays inside the page; the only fonts in the file are the look's; same input, same bytes; all three looks and page sizes; `pages` gives one or two pictures of the right size; 200,000 words in under 60 seconds.
- [ ] **Step 2:** Implement. Look at every kind of page of every look as a picture, and mend what is ugly: widows, headings at the foot of a page, wide gaps.
- [ ] **Step 3:** Run, lint, types. Commit: `typeset a book from data, in three looks`.

### Task 3: The API, the checks, and the editing draft

**Files:** Create `exports/book.py`, `draft.py`, `files.py`, `routes.py`; modify `worker.py` (`HANDLERS`), `app.py`; tests `server/tests/unit/test_book.py`, `server/tests/integration/test_exports.py`.

**Consumes:** Tasks 1 and 2. **Produces**, under `/api/exports`:

| Route | Body | Answer |
| --- | --- | --- |
| `GET ""` | | `{exports: [ExportOut], stalled: bool}`, newest first |
| `POST ""` | `{layout: "draft", piece_ids: [int] \| null}` | 201 `ExportOut`; null is the whole book |
| `POST /checks` | `{piece_ids}` | `{checks: [{code, count, places: [{piece_id, heading_id, title, excerpt}]}]}`; changes nothing |
| `GET /{id}/file` | | the PDF, as a download named `Title, editing draft, 2026-12-29.pdf` |
| `DELETE /{id}` | | 204; its maker or an admin |
| `GET /layout` | | `{look, page_size, title, subtitle, author, looks: [str], page_sizes: [str]}` |
| `PUT /layout` | `{look, page_size, title, subtitle, author}` | the same; admins only |
| `GET /pages/{look}/{page_size}/{n}` | | PNG, `n` 1 or 2; 404 if there is no second page |

`ExportOut`: `id, layout, state, error, created_at, by, title, pieces: null | [{id, title}], pages, bytes, notices, may_delete`.

Rules:
- The whole book is front, body with its parts, and back, in order. Never loose, aside, trash, or hidden pieces. Chosen pieces print in the order of the outline, with the chapter numbers of the whole book, without title page, contents, or the pages of parts. A loose or set-aside piece can be chosen, by itself or with others. One in the trash, hidden, a part, repeated, or unknown is 404 `not_found`; an empty list is 422.
- `checks` codes: `come_back`, `re_edit`, `source_needed`, `unsure_note`, `nothing_written` (a chapter or page without a word), `missing_characters` (its `excerpt` is the characters), `no_title` (only for the whole book). `places` at most 50, `count` is all. Codes with none are left out.
- At most 10 PDFs that are not finished: 409 `too_many_exports`.
- `stalled`: one has waited 60 seconds, none is running with `seen_at` within 2 minutes.
- Files: written to `DATA_DIR/exports/.clcbook-partial/` (backups skip that name), synced, then renamed to `exports/<sha256>.pdf` before the transaction that records it. Two exports may share a file; deleting removes it only when no other row has it. A file that is not there answers 404 `file_gone`.
- The pictures of pages show the first chapter with at least 50 words, else the sample in `book.py` (made up, about 400 words), with only its first 1,500 words. They are made by the server, one at a time, kept in memory (24 at most) by look, size, piece, and revision, and take at most 20 seconds, else 503 `busy`.
- The draft's date is the day in the time zone `TZ`, when it is made.

- [ ] **Step 1:** Failing tests for `book.py`: each node of `shared/writing/cases.json` texts becomes runs whose words equal the text's; private marks, stops, statuses, and notes never appear; neighbors with the same style are joined; `footnote` and `sourceNeeded` in the agreed shape; a `source` part raises `needs_sources`.
- [ ] **Step 2:** Failing tests for each route and rule, with the worker's `work()` run in the test: a draft of a book with parts, front, back, loose, set aside, and trashed pieces holds exactly the right words in the right order; roles; deleting while it is being made leaves no row and no file; two equal PDFs share a file; the disk full while storing fails the job as `no_room` and leaves nothing behind; a title with `/`, quotes, Hebrew, or a line break in the file name; `check_guards` passes.
- [ ] **Step 3:** Implement, run, lint, types. Commit: `make an editing draft, and check the book first`.

### Task 4: The worker's container

**Files:** Modify `compose.yaml`, `server/Dockerfile`, `.dockerignore`, `ops/backup/common.sh`, `ops/backup/restore.sh`, `ops/test/stack.sh`, `ops/test/restore.sh`, `docs/install.md`, `docs/restore.md`, `README.md`.

`worker`: the server's image and settings, `clcbook work --check-folders`, only the network `db`, `/data` writable and no other folder, `restart: unless-stopped`, healthy by `clcbook work --health`, after `migrate`, `stop_grace_period: 30s`. No new setting in `.env`.

- [ ] **Step 1:** Extend `stack.sh`: `worker` in the checks of users, passwords in logs, restart, and privileges; a PDF asked for through nginx is done within 60 seconds, comes down as a PDF, and its file lies in the data folder; with `worker` killed in the middle of one, it is still made after the restart. Extend `restore.sh`: with `worker` running and only `api` stopped, a restore works, a PDF made since is no longer listed, and one made before is listed and comes down after its file was lost from the data folder.
- [ ] **Step 2:** Run, see them fail, implement, run both to the end. `shellcheck`.
- [ ] **Step 3:** Docs: the lists of containers a person sees, what the worker is, where PDFs are, memory measured again, and in "Going back" `--remove-orphans`, so that no newer worker is left running beside an older book. Commit: `run the worker beside the server`.

### Task 5: The Export screen

**Files:** Create `web/src/screens/Export.tsx`, `web/src/exports/*`; modify `App.tsx` (`/export`, `/export/layout`), `Layout.tsx` (link "Export", not for reviewers), `messages.ts`, `Icon.tsx`, `styles.css` (at the end, under its own heading), `web/e2e/fixtures.ts` (starts a worker, empties the three tables), `web/e2e/shots.spec.ts`; tests beside each and `web/e2e/export.spec.ts`.

**Consumes:** Task 3's routes, `useOutline()`.

Mockup, approved ("Export, light" in the mockups): title "Export"; below it two columns. Left, "Before you print": one line for each check with an icon, words such as "2 places to come back to and 2 to re-edit", and "Review", which goes to the place, or opens the list of places if there are several; when nothing is found, one line with a check mark. Right, "What to include": "The whole book" or "Only some chapters" (then a list with checkboxes, by part, with loose pieces under their own heading), the main button "Make PDF", and "You can keep writing while it is made." The three cards of the mockup become one line, "Editing draft: letter, double-spaced, with line numbers", since it is the only layout yet. Below, "Your PDFs": newest first, what it holds, date and time, who made it if not you, pages and size, Download, and Delete, which asks first. Then "The look of your book": its present look, page size, and title, and "Change" (admin only).

`/export/layout`: title, subtitle, and author; page size; the three looks as radio cards, each with its name, one line about it, and the two pages of his own book; "Save" is the main button. Nothing is saved before.

- [ ] **Step 1:** Failing unit and browser tests: making a PDF from the keyboard alone; it shows "Being made" at once, then its pages and Download without reloading; the answer is asked for every 2 seconds only while one is unfinished and the page is visible; a failure says what to do; `stalled` says "The part of the server that makes PDFs is not running" with the command `docker compose up -d`; checks follow the choice; words not yet saved in the outline or a chapter are named before making; the download is a PDF with the words of the book; a new look shows in a new PDF's fonts; leaving with unsaved changes to the layout asks; a contributor sees no Change; axe passes and nothing overflows at three widths in three schemes.
- [ ] **Step 2:** Implement. Look at each screen in three schemes and widths, beside the mockup's description. Commit: `add the Export screen`.

*Pull request: Tasks 1 to 5, once a review of the whole branch and all suites pass.*
