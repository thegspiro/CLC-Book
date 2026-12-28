# Stage 1, Part 2: Writing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Gabriel can build the outline of his book, write chapters and loose pieces, mark places for himself, and go back to any earlier version, without ever losing words.

**Architecture:** Each chapter, preface, or loose piece is one row holding one document, stored as editor JSON. Sections and topics are headings inside that document, each with an id, so moving one is cutting a run of blocks from one document into another; the server does that in one transaction. The browser edits with Tiptap, keeps every unsaved change in IndexedDB, and saves a few seconds later against a revision number and an editing token, so an old window can never overwrite newer work.

**Tech Stack:** Part 1's, plus Tiptap 3.35.3 (`@tiptap/core`, `@tiptap/react`, `@tiptap/pm`, and only the extensions named below) and `diff` 10.0.1 for comparing versions. No other new dependency.

**Spec:** `docs/superpowers/specs/2026-12-27-clc-book-platform-design.md`: "Write", "Writing, Editing, and Focus", "Outline", "Loose pieces", "Look and feel", "Viewing settings", and the undo and take-over rules under "Accounts and permissions".

## Global Constraints

- Part 1's Global Constraints (`2026-12-27-stage-1-part-1-foundation.md`) all still hold: quality tools and versions, colors, widths 390, 820 and 1280, 44-pixel touch targets, no decorative animation, nothing shown by color alone, one main button per screen, CSP, error answers as `{"error": code}` with a message in `web/src/messages.ts`.
- Words are never lost. Any path on which the server refuses a save keeps the refused text, in the browser and, once the server can be reached, as an earlier version.
- Times are UTC in the database and local on screen. All text keeps every Unicode character it was given.
- The CSP does not change: no inline styles or scripts. Tiptap runs with `injectCSS: false`, and no node or mark renders a `style` attribute.
- Request bodies stay limited to 1 MB, except the routes that carry a whole text, which take 8 MB. nginx has the same exception for the same paths.
- A move, reshape, or delete in the outline is one transaction: all of it happens or none of it.
- Every change to the outline can be undone. Deleted pieces stay in the trash for 30 days.
- Only admins create, move, or delete chapters and parts, or move anything between chapters. Contributors edit text and rearrange within a chapter. Reviewers have no access in this part. The server decides; the screen only hides what will be refused.
- Marks and planning notes are private to admins and contributors and never print. Every later reader of a document (exports, guests, reviewers) must go through `document.without_private()`.
- Words on screen are plain: "chapter", "section", "topic", "loose piece", "Set aside", "Trash". Never "document", "node", "sync", or "conflict".
- New tables come with migration `0002`, safe to run again after stopping partway, with a tested downgrade that refuses to discard writing unless `ALLOW_DATA_LOSS=yes`.
- Test texts are made up. The real manuscript is never used or quoted.

## Review Focus

1. **The connection drops in the middle of writing, and the browser is closed.** Reopening the chapter, even days later, offers the unsent words and sends them. If the chapter was changed elsewhere since, both texts survive. (Tasks 4 and 7)
2. **The session ends while a chapter is open.** Sign-in appears over the page; the words stay and are saved after signing in. (Task 7)
3. **The same chapter is open on two devices.** The second offers Continue here; the first becomes read-only at its next save and says where the writing went. (Tasks 4 and 7)
4. **A section is moved in the outline while its chapter is open in the editor.** The editor must not save the old text back over the move. (Tasks 3, 4, and 7)
5. **Text pasted from Word or a web page** carries styles, tables, pictures, and links. The words arrive clean, nothing is refused by the server later, and nothing breaks the CSP. (Tasks 1 and 7)

## Decisions

- **One document per chapter.** Selecting across sections, undo while typing, and versions per chapter need it. Section and topic rows in the outline are read from the document's headings, so they cannot disagree with the text.
- **Headings carry the section's data:** `id` (12 characters from `a-z0-9`), `status`, and `note`. Level 1 is a section, level 2 a topic. Text before the first heading belongs to the chapter itself. The chapter's own title, status, and note are columns.
- **The mark** is an inline mark for words and paragraphs, a `mark` list on a heading for a whole section, and a small inline node, `stop`, for a place with no words selected.
- **Numbers.** Chapters are numbered in order through the whole book, across parts. Front, back, and loose pieces have no number.
- **Undo in the outline** is kept on the server, newest first, 100 steps, and works after closing the browser. A step whose chapters have been written in since can only be undone if it was a plain move, rename, status, or note; otherwise the answer is `changed_since`, and the screen points to Earlier versions.

## File structure

```
server/clcbook/writing/
  document.py     the rules for a text: allowed shape, words, sections, cutting and joining
  outline.py      the tree, and every change to it, with undo
  texts.py        opening, saving, the editing token, earlier versions
  routes.py       the API for all of it
server/migrations/versions/0002_writing.py
web/src/writing/
  types.ts        the shapes the server sends
  schema.ts       Tiptap nodes and marks, matching document.py
  words.ts        counting, matching document.py
  drafts.ts       unsent words in IndexedDB
  saving.ts       when to save, and what to do with each answer (no React)
  Editor.tsx  Toolbar.tsx  ChapterList.tsx  SidePanel.tsx  Marks.tsx
web/src/screens/Outline.tsx  Write.tsx  Versions.tsx
shared/writing/cases.json   made-up texts with their word counts and sections, used by both test suites
```

---

### Task 1: The rules for a text

**Files:** Create `server/clcbook/writing/__init__.py`, `server/clcbook/writing/document.py`, `shared/writing/cases.json`; test `server/tests/unit/test_document.py`.

**Interfaces produced** (a text is a JSON object, `Doc = dict[str, Any]`):

```python
class DocumentError(Exception): code: str        # "bad_text"
EMPTY: Doc                                       # a doc with one empty paragraph
def check(doc: object) -> Doc                    # returns it, or raises
def count_words(doc: Doc) -> int
def sections(doc: Doc) -> list[Section]          # Section: id, title, level, status, note, words, marks, topics
def marks(doc: Doc) -> list[MarkPlace]           # MarkPlace: id, kind, note, excerpt (at most 80 characters), section_id | None
def take(doc: Doc, heading_id: str) -> tuple[Doc, list[Block]]   # the text without that section or topic, and its blocks
def put(doc: Doc, blocks: list[Block], before: str | None) -> Doc  # before that heading; None is the end
def relevel(blocks: list[Block], level: int) -> list[Block]      # its first heading gets this level
def with_new_ids(blocks: list[Block]) -> list[Block]
def without_private(doc: Doc) -> Doc             # no marks, stops, statuses, or notes
```

Allowed shape, and nothing else:

| Node | Holds | Attributes |
| --- | --- | --- |
| `doc` | blocks, at least one | |
| `paragraph` | inline | |
| `heading` | inline | `level` 1 or 2; `id`; `status` one of `not_started`, `drafting`, `ready`, `done`; `note` up to 5,000 characters; `marks` a list of at most one of each kind |
| `blockquote` | paragraphs, at least one | |
| `bulletList`, `orderedList` | `listItem`, at least one | |
| `listItem` | one paragraph, then paragraphs or lists | |
| `sceneBreak` | nothing | |
| `text` | non-empty text, with marks `bold`, `italic`, `comeBack`, `reEdit`, `like` | |
| `hardBreak`, `stop` | nothing | `stop`: `id`, `note` |

Private marks carry `id` (as for headings) and `note` (up to 2,000 characters). Headings stand only at the top level. Lists nest at most 6 deep.

- [ ] **Step 1:** Write `cases.json`: at least ten texts with their expected word count and section titles: empty; words joined by an em dash (two words), a hyphenated word (one), an apostrophe (one), Hebrew, Greek, an emoji, a non-breaking space, a word split across bold and plain (one), a hard break between words (two), nested lists, headings counted as words.
- [ ] **Step 2:** Write the failing tests: each case; every row of the table refused when broken (unknown node, unknown attribute, unknown mark, `style` attribute, heading inside a list, repeated heading id, 7-deep list, a lone surrogate, a NUL character, 100,000-deep nesting without a crash); `take` of a section brings its topics, `take` of a topic stops at the next heading; `take` then `put` before the same neighbor gives back the same text; `put` never leaves `doc` without a block; `without_private` removes all private data and joins split text again; one mark id over several paragraphs is one `MarkPlace`.
- [ ] **Step 3:** Run `pytest tests/unit/test_document.py`. Expected: fails, no module.
- [ ] **Step 4:** Implement. No recursion on input before its depth is known.
- [ ] **Step 5:** Run again, lint, types. Expected: pass. Commit: `add the rules for a text`.

### Task 2: Tables

**Files:** Modify `server/clcbook/models.py`; create `server/migrations/versions/0002_writing.py`; test in `server/tests/integration/test_migrations.py`, `ops/test/restore.sh`.

**Produces:**

| Table | Columns |
| --- | --- |
| `pieces` | `id`; `kind` (`part`, `chapter`, `page`); `place` (`front`, `body`, `back`, `loose`, `aside`, `trash`); `part_id` nullable, to a `part`; `position` int; `title` 300; `status`; `note` text; `text` JSON nullable (null only for a part); `words` int; `revision` int; `updated_at`, `updated_by`; `editor_hash` binary(32) nullable, `editor_id`, `editor_device` 80, `editor_seen_at`; `trashed_at`, `came_from` JSON nullable |
| `piece_versions` | `id`; `piece_id` cascade; `revision`; `title`; `text` JSON; `words`; `created_at`; `created_by` nullable, set null; `reason` (`writing`, `outline`, `restore`, `unsent`, `named`); `name` 120 nullable; index `piece_id, created_at` |
| `outline_steps` | `id`; `at`; `user_id` nullable, set null; `label` 200; `undo` JSON; `undone_at` nullable |

A `page` is a front, back, or loose piece that is not a chapter. A chapter outside `body` keeps its kind, so it comes back as one.

- [ ] **Step 1:** Failing tests: upgrade from 0001 keeps users; the models agree with the migrated tables; running it again after stopping between any two tables works; downgrade refuses with one piece present and works with `ALLOW_DATA_LOSS=yes`; a text with emoji, Hebrew, and Greek comes back equal; a 5 MB text can be stored.
- [ ] **Step 2:** Run, see them fail, implement, run again.
- [ ] **Step 3:** Add a chapter with such a text to `ops/test/restore.sh` and compare it after the restore, byte for byte.
- [ ] **Step 4:** Commit: `add tables for the outline, texts, and versions`.

### Task 3: The outline on the server

**Files:** Create `server/clcbook/writing/outline.py`, `server/clcbook/writing/routes.py`; modify `server/clcbook/app.py`; test `server/tests/integration/test_outline.py`.

**Produces:** all under `/api`, all answering the whole new outline, so the screen never guesses:

| Route | Body | Does |
| --- | --- | --- |
| `GET /outline` | | `{front, body, back, loose, aside, trash, can_undo: label \| null, totals}`; a body entry is a part with its chapters, or a chapter; a chapter has `number`, `sections` with `topics`, `words`, `come_back` counts at each level, `revision` |
| `POST /outline/pieces` | `kind, place, title, part_id?, before?` | adds one |
| `POST /outline/sections` | `piece_id, title, level, before?` | adds a heading and an empty paragraph |
| `PATCH /outline/items` | `item, title?, status?, note?` | renames, sets status or note |
| `POST /outline/move` | `item, to: {place?, part_id?, piece_id?, before?}` | moves a piece, section, or topic |
| `POST /outline/reshape` | `item, into: topic \| section \| chapter \| loose` or `combine_with_previous: true` or `split_before: heading_id` | |
| `POST /outline/trash`, `POST /outline/put-back` | `item` | |
| `POST /outline/undo` | | undoes the newest step |
| `DELETE /outline/trash/{piece_id}` | | deletes for good, one that is in the trash |

`item` is `{piece_id, heading_id?}`. `before` is a piece id or heading id among the new neighbors; absent is the end.

Rules:
- A section cut out by itself (to loose, aside, trash, or a chapter of its own) becomes a piece: its heading becomes the title, status, and note, and its topics become sections. A piece placed into a chapter does the reverse: its title becomes a section heading, its sections become topics, and existing topics stay topics.
- Before a text is changed by the outline, its state is kept as a version with reason `outline`. The change raises `revision` and ends any editing token on that text.
- Deleting a part leaves its chapters in place without a part. Combining chapters puts the second one's text after the first's, under a section heading with its title.
- Positions are rewritten from 0 within a group on every change. All changes take a row lock on one row first (`SELECT ... FOR UPDATE` on the pieces involved in id order), so two at once queue.
- Pieces leave the trash 30 days after `trashed_at`, removed by the next change or read of the outline, with one audit entry for each.
- Every step writes its inverse to `outline_steps`: the reverse move, rename, or status by ids where that is enough, else the earlier texts with the revisions they need.
- Errors: `not_found`, `not_possible` (such as a topic with nowhere to go), `changed_since`, `not_allowed`, `bad_title` (empty or over 300 characters), all with messages in `web/src/messages.ts`.

- [ ] **Step 1:** Failing tests for each route and rule above, and: each kind of change followed by undo gives back an equal outline and equal texts; undo of a move still works after the chapter was written in; undo of a combine then answers `changed_since`; a contributor may move a section within a chapter and gets 403 for the rest; two moves at the same moment both land; numbering across parts; total words equal the sum of chapters.
- [ ] **Step 2:** Run, see them fail, implement, run again. `check_guards` still passes.
- [ ] **Step 3:** Commit: `add the outline API`.

### Task 4: Texts, saving, and earlier versions on the server

**Files:** Create `server/clcbook/writing/texts.py`; modify `routes.py`, `server/clcbook/app.py`, `ops/nginx/site.conf`, `ops/test/stack.sh`; test `server/tests/integration/test_texts.py`, `server/tests/unit/test_app.py`.

**Produces:**

| Route | Body | Answer |
| --- | --- | --- |
| `GET /pieces/{id}` | | `id, kind, place, number, title, status, note, text, words, revision, updated_at, editing: null \| {device, name, mine, idle_seconds}` |
| `POST /pieces/{id}/editing` | `device, take: bool` | `{token, piece}`; 409 `open_elsewhere` when someone is editing and `take` is false |
| `PUT /pieces/{id}/text` | `token, revision, text` | `{revision, words, saved_at}`; 409 `moved_elsewhere` for a dead token, 409 `changed_since` for an old revision |
| `POST /pieces/{id}/editing/leave` | `token` | 204 |
| `GET /pieces/{id}/versions` | | newest first: `id, created_at, by, words, reason, name` |
| `GET /versions/{id}` | | with `text` and `title` |
| `PATCH /versions/{id}` | `name` | names it, or with null removes the name |
| `POST /pieces/{id}/versions` | `text, reason: unsent` or `name` | keeps a refused text, or names the present one |
| `POST /pieces/{id}/restore` | `version_id` | keeps the present text as a version, then puts the old one back |

Rules:
- The token is 32 random bytes; only its hash is stored. The same user can take over at any time; an admin from anyone at any time; a contributor from another person after 15 idle minutes, else 409 `still_writing`. An editor not seen for 2 minutes does not count as open.
- A save with the same token, revision, and text as the last one is answered as it was, so a retry after a lost answer is harmless.
- A save keeps the text it replaces as a version (`writing`) when the newest version is more than 10 minutes old, or when it is the first save of a token.
- After 30 days, `writing` versions thin to the last of each day. Named, `unsent`, `outline`, and `restore` versions stay.
- A trashed piece can be read, not edited: 409 `in_trash`.
- The 8 MB limit applies to exactly `PUT /api/pieces/{id}/text` and `POST /api/pieces/{id}/versions`.

- [ ] **Step 1:** Failing tests for every route and rule, and: two saves at the same revision at the same moment, one wins and the other gets `changed_since`; a save racing an outline move never undoes the move; a 7 MB text passes and 9 MB is refused on those routes, while 1.5 MB is refused on others, through nginx as well; a bad text is refused and nothing changes; the stored words match `cases.json`.
- [ ] **Step 2:** Run, see them fail, implement, run again, including the stack test.
- [ ] **Step 3:** Commit: `add saving, take-over, and earlier versions`.

*Pull request: Tasks 1 to 4.*

### Task 5: Navigation and the outline screen

**Files:** Create `web/src/writing/types.ts`, `web/src/screens/Outline.tsx`, `web/src/ui/Menu.tsx`, `web/src/ui/Dialog.tsx`; modify `App.tsx`, `Layout.tsx`, `Home.tsx`, `api.ts` (`patch`, `put`), `messages.ts`, `styles.css`; tests beside each, `web/e2e/outline.spec.ts`.

**Consumes:** Task 3's routes. **Produces:** `useOutline(): {outline, error, change(call)}`, used by Task 6's chapter list; `<Menu>` and `<Dialog>` (native `<dialog>`).

Mockup: `/mnt/project-files/mockups/Outline-light.png` (approved). The top bar shows only areas that exist: Write and Settings.

- [ ] **Step 1:** Failing unit and browser tests: an empty book shows one sentence and "Add chapter"; adding, renaming in place, status, note; Move to lists every place the item may go and only those; dragging with a mouse lands where the line showed, for a chapter into a part, a section into another chapter, a topic into another section; the same by keyboard through the row's menu (Move up, Move down, Move to); undo names what it will undo ("Undo move"); splitting, combining, and turning one kind into another; loose pieces, Set aside, and Trash below the outline, with Put back and "days left"; deleting for good asks first and names the piece; two changes in quick succession both land; a failed change puts the row back and says why; focus stays on the moved row.
- [ ] **Step 2:** Implement. Drag uses the browser's own drag and drop, no library. On a coarse pointer the handles are absent and Move to does the work.
- [ ] **Step 3:** Check the screen in the three schemes at three widths against the mockup, with 25 chapters and 100 sections. Commit: `add the outline screen`.

*Pull request: Task 5.*

### Task 6: The writing screen

**Files:** Create `web/src/writing/{schema,words}.ts`, `Editor.tsx`, `Toolbar.tsx`, `ChapterList.tsx`, `SidePanel.tsx`, `web/src/screens/Write.tsx`; modify `viewing/viewing.tsx` (writing text size), `App.tsx`, `styles.css`; tests beside each, `web/e2e/write.spec.ts`.

**Produces:** `/write` opens the last piece used on this device, `/write/:pieceId`, and `/write/:pieceId#headingId`. `<Editor text onChange onPlace>` where `onPlace(place: {heading_id | null, mark | null})` drives the right panel. `schema.extensions`: Tiptap extensions giving exactly Task 1's table.

Mockups: `Main.png`, `Panel-text.png`, `Panel-hidden.png`, `Phone-light.png`, `Write-dark.png`, `Write-hc.png`. Cite, Tag, and Photo are absent until they work.

- [ ] **Step 1:** Failing tests: `schema` round-trips every text of `cases.json` unchanged, and `words` agrees with it; toolbar buttons for bold, italic, section heading, topic heading, quote, the two lists, and scene break, with their state announced and the usual shortcuts; a new heading gets a fresh id, and a split, pasted, or duplicated heading never repeats one; pasting Word and web HTML keeps words, bold, italic, headings, lists, and quotes, drops the rest, and causes no CSP report; a table's cells paste as paragraphs; the chapter list follows the text as headings change and jumps on click; the panel shows the current section's title, status, words, and note; Hide and Show for each side, remembered on this device; on a phone both are sheets that return focus when closed; text size in five steps, 16 to 24 pixels, remembered on this device.
- [ ] **Step 2:** Implement. The page is set in the book typeface at about 65 characters. Long chapters: typing in a text of 20,000 words stays under 50 ms a key in the browser test's trace.
- [ ] **Step 3:** Check against the mockups in three schemes and widths. Commit: `add the writing screen`.

### Task 7: Saving that cannot lose words

**Files:** Create `web/src/writing/{drafts,saving}.ts`, `web/src/writing/SaveState.tsx`, `web/src/screens/SignInAgain.tsx`; modify `Write.tsx`, `session.tsx`, `App.tsx`, `action.ts`; tests beside each, `web/e2e/saving.spec.ts`.

**Produces:** `createSaver({pieceId, send, drafts, clock, onState})` with states `saved | waiting | saving | offline | signed_out | moved | changed | refused`, tested without a browser. Drafts are kept in IndexedDB by user and piece with the revision they started from.

Rules: every change is in IndexedDB within 500 ms. A save goes 2 seconds after the last key, and at least every 10 seconds while typing. One save at a time. Offline retries after 2, 5, 15, then every 30 seconds, and at once when the browser says it is online. Leaving the page or hiding the tab saves at once. The state is always in words in the top bar.

- [ ] **Step 1:** Failing tests, each ending with every typed word on the server or offered on screen: connection lost and back; tab closed while offline, reopened, words sent; server restarted; answer lost after the save landed; session ended (sign-in opens over the page, then the save goes through); another device takes over (read-only, names the device, Continue here); the outline changed this chapter meanwhile (the unsent words are kept as an earlier version, the new text loads, and a notice links to that version); a different person signs in on this browser and sees nothing of the first one's drafts; IndexedDB missing or full (a visible warning, saving still works); a 413 or a refused text is said plainly and keeps the draft.
- [ ] **Step 2:** Implement. A 401 no longer unmounts a page that holds unsent words.
- [ ] **Step 3:** Commit: `save while writing, and keep unsent words`.

*Pull request: Tasks 6 and 7.*

### Task 8: Writing, Editing, and Focus, with the three marks

**Files:** Create `web/src/writing/Marks.tsx`, `web/src/writing/views.ts`; modify `Editor.tsx`, `Toolbar.tsx`, `SidePanel.tsx`, `ChapterList.tsx`, `Outline.tsx`, `styles.css`; tests beside each, `web/e2e/marks.spec.ts`.

Mockups: `Panel-edit.png`, `Panel-focus.png`, `Panel-stop.png`.

- [ ] **Step 1:** Failing tests: the three views switch with one click and by keyboard, and keep the cursor and scroll; Focus leaves only the page, Escape and Leave focus return, and Stop here works inside it; each mark goes on a selection, on the paragraph with no selection in Editing, and on a whole section from its heading's panel; Stop here puts a place mark at the cursor and opens its note; two kinds may overlap, the same kind joins; Come back shows in every view but Focus's quiet page shows only its flag, Re-edit and I like this show only in Editing; the list under the chapters counts each kind across the book and jumps to a place, in another chapter too; a note edits in the panel; Remove mark; copying marked words elsewhere does not copy the mark; deleting marked words removes it; the outline's counts agree; screen readers hear the kind of each mark.
- [ ] **Step 2:** Implement, check against the mockups, commit: `add the three views and private marks`.

*Pull request: Task 8.*

### Task 9: Earlier versions

**Files:** Create `web/src/screens/Versions.tsx`, `web/src/writing/compare.ts`; modify `App.tsx`, `Write.tsx`; tests beside each, `web/e2e/versions.spec.ts`.

- [ ] **Step 1:** Failing tests: `/write/:pieceId/versions` lists by day with time, who, words, and why it was kept, in words ("before the outline changed", "unsent words from Tablet"); comparing two shows added and removed words with words or symbols as well as color, unchanged paragraphs folded; a moved section reads as a move, not a rewrite, where its heading id is the same; naming and removing a name; Restore keeps the present text first and says so; restoring while open elsewhere asks to take over; comparing two 20,000-word texts takes under a second.
- [ ] **Step 2:** Implement, check at three widths, commit: `add earlier versions`.

### Task 10: The whole thing, together

**Files:** Create `web/e2e/book.spec.ts`; modify `docs/install.md`, `docs/restore.md`, `README.md` where this part changes them; test through `ops/test/stack.sh`.

- [ ] **Step 1:** One browser test on the built containers: sign in, make two parts, three chapters, a loose piece; write; move a section between chapters; place the loose piece; mark, stop, find both from the list; take over from a second browser; drop the network and come back; restart the api and the database in the middle; compare and restore; make a backup and restore it, and find every word.
- [ ] **Step 2:** Run every suite once from a clean checkout. Commit: `test the writing part end to end`.
- [ ] **Step 3: Gate, with Gabriel.** He writes on his computer, tablet, and phone, moves things in the outline, and tries the three views. iPhone and Android keyboards cannot be tested here, so this is their first test.

*Pull request: Tasks 9 and 10.*
