# Stage 1, Part 3C: Citations in the PDF Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The editing draft prints cited footnotes and the bibliography in Chicago style, and the bibliography can be made as a PDF of its own with the page numbers it has in the whole book.

**Architecture:** The server and the worker read the sources in the same moment as the texts. The process that runs Typst also runs the citation formatter first, so the formatter falls under the same limits: no database settings, a time limit, and one kill. The words of notes and entries reach the templates as data, like all others.

**Tech Stack:** Parts 3A and 3B's. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-27-clc-book-platform-design.md`: "Footnotes and bibliography", "The three PDF layouts" (editing draft), "Parts of the book"; the footnote's shape as in `server/clcbook/word/` and `citations/src/types.ts`.

## Global Constraints

- The Global Constraints of parts 1, 2 and 3B hold. No migration.
- Stay out of `server/clcbook/writing/`, `web/src/writing/`, `server/clcbook/sources/`, `web/src/sources/`, `citations/`. Reading from them is fine.
- No text, title, or file name of the book or of a source is ever logged.
- The formatter gets every source each time, or short forms could come out differently from the screen.
- A worker or server that does not have the formatter says so by failing, with a code of its own.

## Review Focus

1. **A cited source was removed from the list.** Its notes and its entry still print, and the check before a PDF names the places. (Task 1)
2. **A source's title has characters the chosen look does not have.** The check finds them, though they are in no text. (Task 1)
3. **Only some chapters are printed.** Each chapter's first citation is still the full one, and no bibliography comes along. (Task 1)
4. **The formatter hangs or fails.** The job fails with words that say so, the worker lives, and no Node process stays behind. (Task 1)
5. **A book without any source that is cited or always listed.** No empty bibliography page, no line in the contents, and "Only the bibliography" says that there is none. (Tasks 1 and 2)

## Decisions

- **The bibliography comes last,** after every page at the back, and only when the whole book is printed. It has a line in the contents. Double-spaced with line numbers like the rest of the draft, each entry with a hanging indent of 0.5 in. A repeated author is written out each time, as the formatter gives it.
- **The bibliography alone** is `scope.only = "bibliography"` in the row that exists already. The whole book is typeset first to learn on which page its bibliography begins. Then it is typeset alone from that number. It has no title page or contents.
- **Pictures for choosing a look** show cited notes too. They are made anew when the edition or any source changes.
- **The chapter shown for a look is cut first,** and only the notes in what is left are formatted. As it is the beginning of the chapter, they come out the same.
- **Codes:** `citations_failed` (a job, and a page picture), `no_bibliography` (409 when asked for, and a job if the last source went meanwhile). `needs_sources` goes.
- **New checks:** `source_removed` and `source_missing`, each with its places. A place names its source in `source_id`, so that one without a piece leads to the source and not to the title page.

### Task 1: The server and the templates

**Files:** Modify `server/clcbook/exports/{book,draft,pictures,routes,typesetting}.py`, `typeset/book/{draft,text}.typ`; tests `server/tests/unit/{test_book,test_typesetting}.py`, `server/tests/integration/test_exports.py`.

**Consumes:** `format_book(edition, sources, chapters) -> FormattedBook`, `FormatterError`, `store.for_formatter(db) -> tuple[str, list[Json]]`.

**Produces:**
- `POST /api/exports` and `POST /api/exports/checks` take an optional `"only": "bibliography"`, allowed only with `piece_ids: null` (422 otherwise). `ExportOut` has `only: "bibliography" | null`; rows from before have null. Its file is named `Title, bibliography, 2026-12-29.pdf`.
- Checks with `only` look at the title of the book not at all, and at `missing_characters` in the entries only.
- `Text` gains optional `sc`, `sup`, `sub`. `Book` gains `citations: {"edition", "sources", "chapters"}` as given to the process, and `bibliography: list[list[Run]]`, `bibliography_only: bool`, `first_page: int` as given to the templates.

- [x] **Step 1:** Failing tests: a note with words, a source, a locator, prefix and suffix prints as `format_book` gives it, with its italics and small caps; the second citation in a chapter is short, and the first in the next chapter full; notes inside quotes and lists keep their order; `sourceNeeded` between notes shifts nothing; one removed source still prints and is checked; an id that is not there prints `[source missing]` and is checked; the bibliography has its entries in the formatter's order, including one that is only always listed; none for some chapters or without entries; the contents name the page on which it begins; alone, its first page has that same number and `pages` counts its own pages; missing characters in a cited title; a chapter that has only footnotes is not `nothing_written`; the formatter failing, and taking too long, gives `citations_failed`, and no Node process is left; page pictures change after a source is saved.
- [x] **Step 2:** Run them, and see them fail.
- [x] **Step 3:** Implement. `typesetting.start()` starts a new session, and both places that kill the process kill its group. PATH is the only thing added to its environment. The check of missing characters reads every string in the fields of the cited sources, not the formatted notes, so that it stays quick.
- [x] **Step 4:** Tests pass; ruff, format, mypy clean. Typeset a made-up book of 200,000 words with 1,500 cited notes and 300 sources, and write down the time and the memory.
- [x] **Step 5:** Look at the pages of all three looks: notes, small caps, long addresses in entries, the bibliography's first and second page. Commit.

### Task 2: The Export screen

**Files:** Modify `web/src/exports/{WhatToInclude.tsx,Checks.tsx,Past.tsx,types.ts,words.ts,useChecks.ts,useExports.ts}`, `web/src/screens/Export.tsx`, `web/src/messages.ts`, tests beside each, `web/e2e/export.spec.ts`, `docs/install.md` where it says what a PDF holds.

- [x] **Step 1:** Failing tests: a third choice, "Only the bibliography", is sent as `only`, is kept while the person goes away and back, and shows as "The bibliography" among the past PDFs; its checks are read with `only`; `no_bibliography`: "There is no bibliography yet. It lists the sources that footnotes cite, and those marked to be listed always."; `citations_failed`: "The footnotes could not be put into words. Try again. If it happens again, look for a source with something unusual in it."; the two new checks, which lead to the footnote's chapter; unsaved words are asked about as for the whole book.
- [x] **Step 2:** See them fail, implement, and see them pass. In the browser: a chapter with a cited note, stored as the footnote's agreed shape, comes out in the PDF with its bibliography.
- [x] **Step 3:** Lint, format, types, build; look at the screen at 390, 820 and 1280 in all three schemes. Commit.
