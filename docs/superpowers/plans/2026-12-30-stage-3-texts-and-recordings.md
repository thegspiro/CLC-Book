# Stage 3: Source Texts and Recordings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Gabriel keeps the full text of a source, or a recording with its transcript, with the source. He searches all of them at once, reads or hears the passage, and cites it with the page or the time filled in.

**Architecture:** A file is sent through the shared uploads (`0013`) and belongs to one source. What it says is stored as parts in the database: a page of a PDF, a stretch of a Word file, or a line of a transcript with its times. Beside them stands the whole text once more as it is compared, folded as Find in the book does it, so that MySQL finds the files and Python only the places in those. The worker reads files, in a process of its own that may crash. Pages are drawn when they are looked at.

**Tech Stack:** As before, plus `pypdfium2` 5.16.1 (reads and draws PDFs; BSD and Apache), `Pillow` 13.0.0 (JPEG; MIT-CMU), and Debian's `tesseract-ocr` with English in the server image (reads scans; Apache).

**Spec:** `docs/superpowers/specs/2026-12-27-clc-book-platform-design.md`, "Source texts and recordings".

## Global Constraints

- Those of stages 1 and 2 hold: tests first, 390, 820 and 1280 wide, 44-pixel targets, three schemes, nothing by color alone, no style attributes, errors as codes with plain words in `messages.ts`, strict bodies, UTC.
- The repository is public. Every name, text, and recording in tests is made up, and recordings are made by the test itself.
- Admins and contributors only. A reviewer, a guest, or the public is never told that a file is there. Only an admin removes a file or puts it back, as with sources.
- A file that was sent is never changed or deleted. Corrected words stand beside the ones that were read.
- Words on screen: "text", "recording", "transcript", "line", "page". Never "OCR", "cue", "upload", "locator".
- Not mine to change: `writing/document.py`, `shared/writing/`, the rest of `web/src/writing/` but `notes/`, `exports/` but the lines named here.

## Review Focus

1. **A scan with no words, a page that is really empty, and a PDF that mixes both.** Only pages with a picture and no words are read by the machine. (Tasks 1, 2)
2. **A long scan while someone wants a PDF of the book.** It is read ten pages to a job, and other jobs come between. (Task 2)
3. **A phrase that goes over the end of a line, of a page, or of a transcript line**, or is hyphenated in the PDF. It is found, and the place is the one where it begins. (Tasks 1, 2)
4. **Two windows that correct the same line.** The second is told, and keeps its words. (Tasks 2, 3)
5. **A transcript from Word or an old program**: a byte order mark, UTF-16, Windows letters, commas or points in the times, no numbers, tags, a speaker. (Task 1)
6. **A recording that is moved about in while the connection is slow**: byte ranges, and nginx does not store it in memory. (Tasks 2, 5)

## Decisions

- **Printed page numbers.** `first_page` is the printed number of the first page of the file, 1 unless he sets it. It can be below 1, for pages before number 1. Those have no number, and citing them leaves the page empty.
- **Kinds:** `text` (pdf, docx, txt), `recording` (mp3, m4a, wav, flac, ogg), `transcript` (srt, vtt). A transcript belongs to a recording through `recording_id`, or stands alone. Given alone, it goes to the only recording of the source that has none.
- **Citing** gives a page, or a range if the selected words go over a page end, and for a recording the time at which the first selected line begins.
- **Carrying a citation.** Cite in a text or recording keeps the source and place in this window. The Cite menu of a chapter then offers it first. So nothing goes into a chapter anywhere but at the cursor.
- **Play in a footnote** begins 3 seconds before the time. With several recordings on one source there is a button for each.
- **Finding** ignores capitals, accents, and the style of marks, as Find in the book does, and finds the words as they were typed, in that order.
- **Correcting** compares with the words that were shown, not with a number, so a restore needs no new numbers here.
- **No words in a Word or text file have a page**, unless the text file has page breaks (form feeds).

---

### Task 1: Reading files

**Files:** Create `server/clcbook/attached/{__init__,kinds,transcripts,folding,reading,pages,scans}.py`, `server/tests/unit/test_attached_*.py`, `server/tests/pdf_files.py` (makes small PDFs, with words, with a picture of words, empty). Modify `server/pyproject.toml`, `uv.lock`, `server/Dockerfile`, `.github/workflows/ci.yml`.

**Interfaces produced:**

```python
kinds.PURPOSES: dict[str, ...]; kinds.extension_of_text(first: bytes) -> str | None   # and _recording, _transcript
@dataclass(frozen=True) class Line: starts_ms: int; ends_ms: int; words: str
transcripts.read(data: bytes) -> list[Line]            # raises ReadingError("not_transcript")
transcripts.written(lines) -> str                      # WebVTT
folding.seek(words: str) -> tuple[str, list[int]]      # as compared, and where each character came from
@dataclass(frozen=True) class Page: words: str; is_scan: bool
reading.read(path: Path, extension: str) -> Reading(parts: list[Page], has_pages: bool)
pages.draw(path: Path, n: int, width: int) -> bytes    # a JPEG, in a process of its own
scans.words_on(path: Path, n: int) -> str
```

- [ ] Failing tests, implementation, `ruff`, `mypy`. Commit.

### Task 2: Keeping, finding, and correcting

**Files:** Create `server/clcbook/attached/{store,find,jobs,routes}.py`, `server/migrations/versions/<next>_attached.py`, integration tests. Modify `models.py`, `app.py`, `startup.py`, `exports/worker.py` (two handlers), `ops/test/restore.sh`.

| Table | Columns |
| --- | --- |
| `source_files` | `id`; `made_key` unique; `source_id` (restrict); `kind`; `recording_id` null; `file_name`; `extension`; `sha256`; `bytes`; `first_page` 1; `has_pages`; `job_id` null; `read_at` null; `sought` LONGTEXT, compared by its bytes; `created_at`; `created_by`; `removed_at` |
| `source_parts` | `file_id`, `n` (key); `begins`, where it stands in `sought`; `starts_ms`, `ends_ms` null; `words`; `was` null, the words before the first correction; `scan` null, `waiting` or `read`; `updated_at`, `updated_by` null |

| Route under `/api/source-files` | Does |
| --- | --- |
| `GET` | every file, with how far its reading is |
| `POST {key, source_id, upload_id, recording_id}` | attaches what was sent |
| `PUT /{id} {first_page}` | the number printed on its first page |
| `POST /{id}/remove`, `/put-back`, `/read-again` | |
| `GET /{id}/file` | the file, whole or in ranges |
| `GET /{id}/pages/{n}?width=` | a picture of the page |
| `GET /{id}/parts?from=&count=` | the words |
| `PUT /{id}/parts/{n} {before, words}` | corrects them; 409 `words_changed` |
| `POST /find {words, source_id, file_id}` | places, at most 200, with how many there are in each file |

- [ ] Failing tests, implementation, the migration both ways and cut off half way. Commit.

### Task 3: The screens

**Files:** Create `web/src/attached/` (`types`, `server`, `AttachedProvider`, `words`, `carried`, `Attached`, `AttachFile`, `Reader`, `Recording`, `useFoundIn`), `web/src/screens/{SourceText,SourceFind}.tsx`, tests, `web/e2e/attached.spec.ts`. Modify `App.tsx`, `Source.tsx`, `Sources.tsx`, `messages.ts`, `styles.css`, `csp.ts`.

- [ ] Texts and recordings on the page of a source; `/sources/:sourceId/files/:fileId` to read or hear; `/sources/find` to search all. Commit.

### Task 4: Citing and hearing in a chapter

**Files:** Modify `web/src/writing/notes/{CiteMenu,CiteDialog,SourcePicker,NotePanel}.tsx`; create `web/src/writing/notes/{InItsText,Hear}.tsx`.

- [ ] The carried citation first in the Cite menu; "Find the page in its text" beside the page field; Play and "Read page 12" in a footnote. Commit.

### Task 5: Everything around it

- [ ] The file of everything, `docs/install.md`, `docs/restore.md`, nginx, the image with `tesseract`, `ops/test/stack.sh`, the restore test. Then every suite, a review, pictures, and the pull request.
