# Stage 1 roadmap: Writing and sources

**Spec:** `docs/superpowers/specs/2026-12-27-clc-book-platform-design.md`

Stage 1 has four parts that can each be built, tried, and judged alone, so it gets four plans. Part 1 is written in full in `2026-12-27-stage-1-part-1-foundation.md`. Parts 2 to 4 get their own full plan just before each starts, because they depend on the result of the typesetting trial, on interfaces that part 1 creates, and (part 4) on the real Word file. Part 4 is built in two steps: Word files that come in and go out (`2026-12-29-stage-1-word-engine.md` and `2026-12-29-stage-1-part-4a-word-screens.md`), and then Zotero and the full download (`2026-12-29-stage-1-part-4c-zotero-and-download.md`), which are the last of stage 1.

| Part | What Gabriel can do at the end | Needs first |
| --- | --- | --- |
| 1. Foundation | Judge a typeset trial chapter. Sign in on the server with a passkey, choose a viewing scheme, see that last night's backup worked. | Plan approval. The permanent web address before the last task. |
| 2. Writing | Build the outline, write chapters, use Writing, Editing, and Focus, and go back to earlier versions. | Part 1 |
| 3. Sources and the editing draft | Keep a source list, cite, mark Source needed, add explanatory notes, and make the editing draft PDF with footnotes and a bibliography. | Part 2 and the trial result |
| 4. Word import and full download | Bring in the Word file, check its footnotes, bring in sources from Zotero, and download everything. Stage 1 is then complete. | Part 3 and the Word file |

## Where each stage 1 requirement lands

| Design section | Part |
| --- | --- |
| Risks: typesetting trial. How it runs: containers, access, secrets. Accounts: Gabriel's passkeys, recovery code, last-resort command. Backups and tested restore. Viewing: three schemes, per device, follow-device switch. | 1 |
| Write: chapter list, right panel, Hide buttons, saving every few seconds, offline typing, versions, Continue here, phone sheets. Viewing: writing text size. Writing, Editing, and Focus, with the three marks. Outline: all of it, including Set aside, trash, undo, statuses, counts, planning notes. Loose pieces. | 2 |
| Sources (list, forms, previews, where cited). Footnotes and bibliography: all of it, including the three Cite choices and the 17th edition setting. The editing draft layout, the background worker, and the checks shown before a PDF. One project layout that drives every export, book looks with previews, and exporting the bibliography alone. Citing a time in a recording, such as 25:00, as well as a page. | 3 |
| Bringing in your Word file: all of it. Zotero import. Photos already in the Word file, with captions. The “##” marks, picture credits, and existing index marks in that file. Word export of the book, a chapter, a loose piece, or the bibliography. Full download: Word copy with real footnotes, photos, Zotero-readable source list. Upload in pieces. Stage 1 test on Gabriel's own devices. | 4 |

The design's index, tagging, photo library, other people's accounts, guest passwords, public sections, reading copy, and print-ready book, research pages, source texts and recordings, and the remaining parts of the book belong to stages 2 to 5 and are not planned here.

## Decisions that hold across all four parts

- **The manuscript stays private.** It names living people. It is never committed, quoted in the repository, or used as test data. Import tests use a made-up file with the same constructions.
- **One Python code base, several containers.** The server and the later worker share the `clcbook` package and one image, started with different commands.
- **One citation formatter.** Part 3 adds a TypeScript package around `citeproc` 2.5.0 and the Zotero style files. The browser imports it, and the worker runs the same package with Node, so the screen and the PDF cannot disagree.
- **Uploaded originals are stored by content hash and never rewritten.** This makes "never altered" checkable and lets the nightly backup copy only new files.
- **Slow work goes in a MySQL job table** that the worker reads (part 3). No extra queue product.
- **Sharing comes in stage 4, but stage 1 leaves room for it.** Guests and the public are not accounts, so the accounts table has no guest role. Part 2 stores versions so that a copy of one section, not only a whole chapter, can be frozen and shown later.
- **Every database change is an Alembic migration with a tested downgrade.** A downgrade that would discard writing refuses to run unless it is told to.
