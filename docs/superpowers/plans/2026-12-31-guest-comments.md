# Guest comments Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A guest comments on words of a part that is shared with guests, and the author answers, deals with, or deletes each comment.

**Architecture:** Two new tables. Readers use `/api/read/{slug}/comments`, answered from the copy in `shares` alone, as all of `/api/read` is. The author uses `/api/sharing/comments`. Where a comment stands is worked out each time from the words it is about, so publishing again needs no change of the comments.

**Tech Stack:** as the rest: FastAPI, SQLAlchemy, Alembic, MySQL, React, TypeScript. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-30-sharing-design.md`, "Guest comments".

## Global Constraints

- The repository is public: made-up names and texts only, no manuscript text, no secrets.
- Migrations only add, can be cut off half way and run again, and their downgrade refuses while there is a comment. Take the next free number just before the pull request.
- No route tells a guest of another guest's comment, of the author's account, or of a part they may not read. All that cannot be read is answered alike: 404 `not_found`, or 401 `guest_password` for a part for guests.
- A guest's name and comment are shown as text, never as markup. Both are cleaned as `clean_label` cleans a label; a comment keeps its line breaks.
- Limits: name 80 characters, comment and reply 4,000, words it is about 1,000, words on each side 60.
- Comments can be written only in a part for Guests, by whoever may read it with a guest password. Whoever is signed in reads them on the Sharing screen instead.
- Plain words on screen, 44 px targets, the three viewing schemes, 320 px and wider, keyboard and screen reader. No style attributes, no new framework.
- What was typed is never lost: not when sending fails, the password was canceled, or the part was published again meanwhile.

## Review Focus

1. The part is published again while a guest is writing: the comment is kept and sent once the words are found again, or the guest is told that they are gone and keeps what they typed.
2. The same words stand several times in the part: the comment stays with the one that was selected, also after words were added before it.
3. Characters outside the first 65,536 (an emoji, an old script) before the words: places are in the units of a browser's string on both sides.
4. The part is taken down, its section moves to another chapter, or its chapter is deleted for good: the author keeps every comment, with the title of the part and the words.
5. A second press of Send, or a lost answer: one comment, not two.

---

### Task 1: Tables, places, and routes

**Files:** Create `server/migrations/versions/<next>_comments.py`, `server/clcbook/sharing/places.py`, `server/clcbook/sharing/comments.py`. Modify `models.py`, `sharing/reading.py`, `sharing/routes.py`, `startup.py` (the list of later tables), `ops/backup/restore.sh`, `ops/test/restore.sh`, `ops/nginx/site.conf`, and every list of tables that has `shares`. Test `server/tests/unit/test_places.py`, `server/tests/integration/test_comments.py`, `test_comments_migration.py`, `test_open_routes.py`, `ops/test/stack.sh`.

**Tables**

- `comments`: `id`; `share_id` null, foreign key `SET NULL`; `part_title` varchar(300); `writer_hash` binary(32), indexed; `key` char(36), unique with `writer_hash`; `name` varchar(80); `words`, `before`, `after` (text, varchar(60), varchar(60)); `place` int, null when the comment is about the whole part; `said` text; `written_at`; `dealt_with_at` null.
- `comment_replies`: `id`; `comment_id` foreign key `CASCADE`; `key` char(36), unique with `comment_id`; `said`; `written_by` user or null; `written_at`.

**Places** (`places.py`, no database)

- `plain(blocks: list[Block]) -> str`: the text of a copy as the page counts it. Each paragraph and heading is its text runs in order, with a `br` as one line break and a footnote as nothing; they are joined by one line break, those in quotations and lists too. A `break` and an unknown block are nothing at all.
- `find(text: str, words: str, before: str, after: str, place: int) -> int | None`: where the words stand now. Of all places that have the words, the one with the longest agreement of what stands before and after, and of those the nearest to `place`. Runs of white space count as one space when nothing matches exactly. None if the words are nowhere.
- Places go in and out in UTF-16 units: `to_units(text, index)` and `from_units(text, units)`, the second refusing the middle of a pair.

**For guests**

- `GET /api/read/{slug}/comments` gives `{name: str, comments: [{id, place: int | null, words, name, said, written_at, replies: [{id, said, written_at}]}]}`: only those of this device, the oldest first. `place` is null for the whole part and when the words are gone; `is_gone: bool` says which. `name` is the one this device gave last, or "".
- `POST /api/read/{slug}/comments` with `{key, name, said, words, before, after, place}`; the answer is the one comment. The words must stand in the copy (`find`), otherwise 409 `words_gone`. The same key again gives the same comment. An empty name or comment: 422 `name_missing`, `comment_missing`.
- The device is known by a cookie of its own, `__Host-clc_writer`, a new token as for a guest, for 400 days, set with the first comment and again with each later one. Only its hash is kept. It opens nothing: the guest password is asked for as before.
- At most 100 comments a day from one device and 2,000 not dealt with in all: 429 `too_many_comments`. nginx slows `POST` to these addresses for each visitor, in a zone of its own.
- A part that is public, private, or in the trash takes no comments, and shows none.

**For the author** (admins only, `/api/sharing/comments`)

- `GET /api/sharing/comments[?piece_id=]` gives `{comments: [{id, part: {id, piece_id, heading_id, title} | null, part_title, place, is_gone, words, before, after, name, said, written_at, dealt_with_at, replies}]}`, in the order of the outline, then of the text, then of time; those without a part last.
- `POST /{id}/replies {key, said}`, `DELETE /{id}/replies/{reply_id}`, `POST /{id}/dealt-with {dealt_with: bool}`, `DELETE /{id}`. Each answers the changed comment, or 204 for a deleted one.
- `PartOut` gets `open_comments: int`, those not dealt with.

- [ ] Tests first for each line above, and for each line of Review Focus; then the code. `test_open_routes.py` names the two new open routes.
- [ ] Two devices never see each other's comments; a canceled password closes them; the answers hold no key but those above.
- [ ] A restored backup has the comments, and its parts are private, as now.

### Task 2: The guest's side

**Files:** Create `web/src/reading/comments/` (`places.ts`, `useSelection.ts`, `Comments.tsx`, `CommentForm.tsx`, and tests). Modify `Blocks.tsx`, `Part.tsx`, `messages.ts`, `styles.css` (at the end). Test `web/e2e/comments.spec.ts`.

- [ ] `places.ts`: `plain(blocks)` and the place of a DOM selection in it, the same as `places.py`. Both are tested with one file of cases, `shared/reading/places.json`. Numbers of footnotes in a selection are no part of the words. A selection that begins or ends outside the text is cut to it; one of only white space is none; one that is too long says so.
- [ ] When words are selected in a part for guests, a bar at the lower edge offers **Comment on these words**. It does not cover the words or the phone's own menu, and does not end the selection. At the end of the text a button **Comment on the whole page** needs no selection, for whoever cannot select.
- [ ] The form shows the words, asks for the name the first time and has it filled in later, and says: "Only the author sees this." Send, Cancel. What was typed stays on the device until it was sent, by part. If the server says `words_gone`, the page opens the new copy, keeps the form, and says what became of the words; the guest may then select others or send it about the whole page.
- [ ] Words that this device commented on are marked, not by color alone. A button after them opens the comment and the replies. A list "Your comments" at the end has all, with those whose words are gone.
- [ ] Nothing of this is on a public part or for whoever is signed in.

### Task 3: The author's side

**Files:** Create `web/src/comments/` (`CommentList.tsx`, `CommentCard.tsx`, `useComments.ts`, tests) and `web/src/screens/Comments.tsx` (`/sharing/comments`). Modify `Sharing.tsx`, `PartList.tsx`, `sharing/types.ts`, `App.tsx`, and by agreement with their owner one line in `Write.tsx` and `SidePanel.tsx`.

- [ ] The Sharing screen says how many comments wait, in all and for each part, with a link to them.
- [ ] A card has the words with a little around them, the name, the day, the comment, and the replies; Reply, Dealt with (and back), Delete, which asks once more in the card. Those dealt with are folded away. If the words are gone it says so.
- [ ] Beside the chapter, the Details panel has the comments of that chapter that wait, and pressing the words goes to them in the text if they are still there.
- [ ] A reply that could not be sent stays in its field.

### Task 4: The whole

- [ ] `docs/install.md`: one more line for what a guest's browser asks for, and what is kept of a guest. All suites, `stack.sh`, `restore.sh`, WebKit for the selection. Number the migration, open the pull request.
