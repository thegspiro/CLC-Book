# Stage 2: People, Places, Things, and the Index Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Gabriel keeps one record for each person, place, and thing, tags names in the text with it, and gets a finished index in the PDF and the Word file.

**Architecture:** A record is a row in `subjects`, built like a source: a key made by the browser, revisions, earlier versions. A tag is a mark in the text that names the record's number; whatever is counted, listed, or printed of tags is read from the texts, and never stored twice. The index is built by Typst from the tags at each export, so its page numbers are those of that layout.

**Tech Stack:** That of stage 1. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-27-clc-book-platform-design.md`: "People, places, and things", "Research pages", "The index", "Write", "Accounts and permissions".

## Global Constraints

- The Global Constraints of stage 1, parts 1, 2, 3b and 3c hold: tests first, widths 390, 820 and 1280, 44-pixel targets, three schemes, nothing by color alone, no style attributes, the CSP unchanged, errors as `{"error": code}` with plain words in `web/src/messages.ts`, request bodies that forbid unknown keys, no text of the book in logs or errors.
- The repository is public and the platform holds real writing about living people. Everything in code, tests, and commit texts is made up.
- Migrations may be run again after stopping half way, and refuse a downgrade that would discard something. Numbers follow the merge order: `0009_subjects.py` first.
- Records and tags are for admins and contributors only. A reviewer's request for a record is 403, and no text that a reviewer gets has a tag in it.
- Only an admin merges records or removes one.
- Tagging never changes a word of the text, and nothing is ever tagged without a person's yes.
- Words on screen: "People and places" (the area), "person", "place", "thing", "Tag", "Other names", "Find mentions", "Passing mention", "Subheading". Never "entity", "record type", "node", "alias", or "metadata".

## Review Focus

1. **Two people edit the same record, or the answer to a save is lost.** As with a source: nothing is overwritten unseen, and a second try makes no second record. (Task 1)
2. **Tags that overlap**: a name inside a longer passage about a subject, two names on the same words, a tag across three paragraphs. Each stands on its own, and taking one away leaves the other. (Tasks 3 and 4)
3. **Text with tags is moved, split, combined, copied, pasted, restored, or compared.** Each tag is still one tag, for the same record. (Tasks 3 and 4)
4. **A record is merged or removed while a chapter that names it is open somewhere.** No save is refused for it, and the index follows. (Tasks 1, 3 and 7)
5. **Names that Find mentions must not mistake**: "Ann" in "Anniversary", "C.J." at the end of a sentence, "Smith's", a name over a line break or with a footnote in it, letters with accents. (Task 5)

## What everyone can rely on

A tag is a mark on text and on what stands in a line, beside bold, italic, and the private marks:

```json
{"type": "tag", "attrs": {"id": "a1b2c3d4e5f6", "subject_id": 12, "sub": "early ministry", "listed": true}}
```

- `id`: 12 characters from a to z and 0 to 9. Wherever the same id stands, `subject_id`, `sub`, and `listed` agree. All places with one id are one tag: on a few words a mention, over several paragraphs a passage, which prints as a range.
- `sub`: the subheading, at most 200 characters, "" for none. `listed`: false for a passing mention, which the index leaves out.
- A text may have many tags on the same words, each with another id, at most 20.
- Whether there is such a record is not asked when a text is saved, so that no save is refused for it.
- Inside the words of a footnote the same mark may stand on its text nodes. An id stands either in the text or in one footnote, not in both.
- A merged record keeps its row and says in `merged_into` which one took it up. Tags are never rewritten: whoever reads them follows `merged_into` to its end.

## Decisions

- **The name is one line, as the index prints it**: "Avery, Thomas". Where words of a sentence are looked for, "Avery, Thomas" also stands for "Thomas Avery".
- **Other names** each can print as a pointer in the index ("Tom, see Avery, Thomas"). Off at first.
- **Things have a kind of their own** in plain words, chosen from organization, event, ministry, publication, subject, or other.
- **Five pull requests**, each of use by itself: records (Tasks 1 and 2), tags (3 and 4), Find mentions and the index marks from Word (5 and 6), the index (7 and 8), research pages with facts and family (9 and 10).
- **Once a chapter has a tag, the release before cannot save it**, as it was with footnotes. The pull request and the guide say so.

---

### Task 1: Records on the server

**Files:**
- Create: `server/clcbook/subjects/{__init__,store,routes}.py`, `server/migrations/versions/0009_subjects.py`
- Modify: `models.py`, `app.py`; what `sources/store.py` and this share goes into one place only if that stays small and changes nothing for sources
- Test: `server/tests/integration/{test_subjects,test_subjects_migration}.py`, `server/tests/unit/test_subjects.py`

**Interfaces — Produces:**
- Tables. `subjects`: `id`, `made_key` String(12) unique, `kind` String(20), `thing` String(20) null, `name` String(300), `others` JSON, `note` MEDIUMTEXT, `facts` JSON (always `{}` until Task 9), `revision`, `created_at`, `updated_at`, `updated_by`, `removed_at` null, `merged_into` null (FK to `subjects.id`, RESTRICT). `subject_versions` as `source_versions`, with `kind, thing, name, others, note, facts`.
- `kind`: `person | place | thing`. `thing`: `organization | event | ministry | publication | subject | other`, set if and only if `kind` is `thing`. `others`: at most 50 of `{"name": str, "points": bool}`, names of 1 to 300 characters, no two alike apart from letter case. `note` at most 20,000.
- Routes under `/api/subjects`, Writer unless said: `GET ""` → `{"subjects": [SubjectOut]}`, all of them, also removed and merged; `POST ""` with `key` → `SubjectOut`; `PUT /{id}` with `revision`; `GET /{id}/versions`; Admin: `POST /{id}/remove`, `POST /{id}/put-back`, `POST /{id}/merge {"into": id}`, `POST /{id}/unmerge`. `SubjectOut`: `id, kind, thing, name, others, note, revision, updated_at, removed, merged_into`.
- Errors: `not_found`, `bad_subject` 422, `subject_changed` 409, `subject_removed` 409, `cannot_merge` 409.
- `store.ends(db) -> dict[int, int]`: for each merged record the one at the end of its chain.

Merging: the name and other names of the one that goes are added to the other names of the one that stays, without doubles, as a new version of it, and its private note is added below the other's under its name if there is room (else 409 `note_too_long`). Merging two at the same moment, each into the other, makes no circle. A record that others were merged into can be merged on. `unmerge` gives the row back as it was; what was added to the other stays there, and the screen says so.

- [ ] Tests first: Review Focus 1; roles; every rule above with one that breaks it; merge into itself, into a removed one, into one that is merged itself (goes to its end), a circle at the same moment; the audit names removing, putting back, merging, unmerging. Migration as for 0004, twice, cut off half way, downgrade refused with rows.
- [ ] Implement, ruff, mypy, these tests. Commit.

### Task 2: The screens for records

**Files:**
- Create: `web/src/subjects/*`, `web/src/screens/{People,Person}.tsx`
- Modify: `App.tsx`, `ui/Layout.tsx` (one link), `messages.ts`, `styles.css` (at the end)
- Test: beside each, and `web/e2e/people.spec.ts`

`/people`: the list with search (name, other names, notes; accents aside), a choice of person, place, thing, "Add", what was not saved, and what was removed. `/people/new`, `/people/:id`: the form (kind, name with a hint how the index prints it, other names each with "Print a pointer to it in the index", private notes), saved as a source is, with drafts on the device; earlier versions; "Merge with another", which shows both side by side before it is done, and "Take apart again"; "Remove". Build on what `web/src/sources/` has: share code where a third use shows the shape, without changing how sources behave.

- [ ] Tests first; browser at three widths with axe; screenshots looked at in three schemes. Commit.

### Task 3: Tags in a text, on the server

**Files:**
- Modify: `server/clcbook/writing/{document,compare,texts,view,routes,pieces,hidden}.py` as far as needed, `shared/writing/*`
- Test: `server/tests/unit/{test_document,test_compare}.py`, `server/tests/integration/{test_texts,test_outline}.py`

**Interfaces — Produces:**
- `document.check` accepts the mark as described above and refuses anything else: `bad_text`.
- `document.tags(doc) -> list[Tagged]`, in the order of the text: `Tagged(id, subject_id, sub, listed, excerpt, section_id, note_id: str | None, blocks: int)`; `excerpt` as for the marks (at most 80 characters), `note_id` for one in a footnote, `blocks` the number of paragraphs it stands on.
- `GET /api/tags` (Writer) → `{"pieces": [{"piece_id", "tags": [...]}]}`, of every piece that `GET /api/notes` answers for, in the same way.
- Moving, splitting, combining, and copying keep each tag; `put` gives an incoming tag a new id where one there has it, also if they agree, so that two mentions do not become one; a passage that is split in two pieces is a tag in each. A comparison shows no change where only tags differ, as for private marks. The Word import, exports, and word counts are the same with tags as without.
- What a reviewer may read has no tags.

- [ ] Tests first: Review Focus 2, 3; the shared cases in `shared/writing/` that the browser's checks use too; a text of 20,000 words with 2,000 tags within the time that the present tests allow. Commit.

### Task 4: Tagging in the editor

**Files:**
- Create: `web/src/writing/tags/*`
- Modify: `web/src/writing/{schema,Toolbar,SidePanel,Editor}.ts*` and what they need, `Write.tsx` as little as possible
- Test: beside each, and `web/e2e/tags.spec.ts`; WebKit config takes it up by itself

Select words, press Tag (Ctrl+Alt+T, Cmd+Option+T): a dialog with the records whose name or other names fit the words, best first, a search, and "New person / place / thing" with the words filled in, a person's turned round ("Thomas Avery" → "Avery, Thomas"). With nothing selected, the word at the cursor. Tagged words have a quiet dotted line in the Writing and Editing views and none in Focus, and it never stands for anything by color alone. The right panel shows the tag at the cursor: whose it is, its other places in this chapter, "Passing mention", "Subheading" with those that were used before for the same record, "Another person or place", "Take the tag off"; where two tags overlap, both. A passage: select across paragraphs. Typing at the edge of tagged words does not make the tag longer; typing inside does. Copying to other programs carries no tag. Every step can be undone.

- [ ] Tests first: Review Focus 2 and 3 in the browser, phone and tablet widths, WebKit. Commit.

### Task 5: Find mentions

**Files:**
- Create: `server/clcbook/writing/mentions.py`, `server/migrations/versions/0010_mentions.py`, `web/src/mentions/*`, `web/src/screens/Mentions.tsx`
- Modify: `server/clcbook/models.py`, `writing/{outline,routes,view}.py`, `web/src/App.tsx`, `screens/{People,Person}.tsx` (one link each), `messages.ts`
- Test: `server/tests/unit/test_mentions.py`, `server/tests/integration/{test_mentions,test_mentions_migration}.py`, beside each web file, `web/e2e/mentions.spec.ts`

**Interfaces:**
- Consumes: `find.lines`, its folding of letters, `find.state_of` (find and replace, pull request 21); `subjects.store.ends`; `document.tags`; `Outline` with its undo.
- Produces: `mentions.look(subjects, title, doc) -> list[Mention]`, a `Mention` with `line`, `start`, `end` (as `find` counts lines and characters), `subject_ids`, `before`, `words`, `after`, `key`; `mentions.put_tags(doc, places) -> Doc`; `POST /api/mentions/find {"subject_id": int|null, "refused": bool}`, `POST /api/mentions/tag {"pieces": [{"piece_id", "state", "places": [{"line", "start", "end", "subject_id"}]}]}`, `POST /api/mentions/refuse` and `/unrefuse {"places": [{"key", "subject_id"}]}`. All for admins and contributors.

What is looked for: the name of each record in use, its other names, and for "Avery, Thomas" also "Thomas Avery", wherever they stand as whole words. A name with a capital is found only with it; accents and the style of quotation marks make no difference. "Smith's" is found for "Smith" and the tag takes "Smith" only. Of several names of one record at one place the longest counts. Where a name fits several records, it is one place with a choice among them.

Left out: titles of chapters and the words before and after a citation, as no tag can stand there; words that have a tag of the same record; words inside a tagged name (a tag on one line, of at most 60 characters) of any record; and what somebody said no to. A name inside a longer passage about somebody else is still offered.

A no is a row in `mention_refusals`: the record, and `key`, the SHA-256 of the folded words with 60 characters on each side. So it holds when the text is moved, and is asked again when the words around change. Refusals follow a merge as tags do. "Show those I said no to" brings them back.

A yes goes through `Outline`, all or none, refused with `changed_since` if a piece was changed after it was looked through, and can be undone in one step like a replacement. Each place gets a tag of its own, listed, without a subheading.

The screen, at `/people/mentions` and from a record's page for that record alone: by chapter, each place with its sentence, the names it could be, "Yes" and "No"; a place leads into the text. For one record and one of its names, "Yes to all N places" after they were shown and once more confirmed. Focus goes on to the next place. A piece with words that are not saved in this browser says so, as on the page of find and replace.

- [ ] Tests first: Review Focus 5; a name in bold and across a line break; two people with the same surname; a no that survives a move and a merge; two people at work at once; a book of 150,000 words with 500 records within two seconds on the server. Commit.

### Task 6: Index marks from the Word file

**Files:**
- Create: `server/clcbook/transfer/index_marks.py`, `web/src/import/IndexMarks.tsx` or the place that fits the folder
- Modify: `server/clcbook/transfer/routes.py`, the page of an import, `web/src/screens/People.tsx` (one link)
- Test: unit, integration, `web/e2e/index-marks.spec.ts`

**Interfaces:**
- Consumes: `transfer/saved.py` (`index_marks` with `at`, `entry`, `sub`, `see`), the version named "From the Word file" of each piece, `mentions.put_tags`, `subjects.store.add`.
- Produces: `GET /api/imports/{id}/index-marks`, `POST` of the same with what each name becomes.

Shown first, one row for each name in Word: how many places, its subheadings, and what it becomes: a record that has this name already, or a new person, place, or thing, or nothing. A name with a comma is proposed as a person; all others have to be chosen. "See" marks become another name of the record they lead to, with its pointer in the index switched on.

A mark stands after the words it is about. Its tag goes on the entry's name, turned either way, or its last word, if that ends within 60 characters before the mark in the same line; else on the one word before the mark. The place in the text of today is the line whose words are still the same, or the only one that still has the 40 characters on each side; if there is none, the row says so, and nothing is guessed. Doing it twice makes nothing twice: a place that has a tag of that record with that subheading is done.

- [ ] Tests first, with made-up Word files of the present fixtures. One step back undoes the tags; records stay. Commit.

### Task 7: The index in the PDF

**Files:**
- Create: `server/clcbook/exports/index.py`, `typeset/book/index.typ`
- Modify: `server/clcbook/exports/{book,typesetting,routes,worker}.py`, `typeset/book/{draft,text,looks}.typ`, `web/src/exports/*`
- Test: `server/tests/unit/test_index.py`, `test_exports.py`, `ops/test/book.sh` if it checks the parts of a book, `web/e2e/export.spec.ts`

**Interfaces:**
- Consumes: `document.tags`, `tag_marks`, `subjects.store.ends`; the approach of `typeset/trial/index.typ`.
- Produces: `index.build(entries, subjects) -> Index` for Task 8, sorted and ready: for each entry its name, letter, pointers, and subheadings, each with its places; `Only` takes `"index"`; `Book["index"]`.

Python decides what is in the index and in which order; Typst adds the page numbers of the layout. A mark in the text only carries the number of its tag. Tags are read before private marks are taken out, since a tag can stand on a stop, which never prints; what private marks say never reaches the typesetter.

- A tag on one line is the page where it begins. A tag over several paragraphs is a range, or one page if it begins and ends on it. In a footnote it is 45n3. The same page twice prints once, and a page inside a range of the same entry and subheading is covered by it; a note is not.
- An entry has its own pages first, then the subheadings by the alphabet, each on a line of its own. Unlisted tags count for nothing. Records that are merged count as the one at the end; those of removed records are left out, and the checks before an export name them and lead to the places.
- Order: by letters, without regard to capitals, accents, spaces, and signs, up to a comma, then what follows it (as the Chicago Manual advises). Numbers stand first. A space between letters.
- An other name with its pointer switched on prints as "Tom, *see* Avery, Thomas", only if the entry prints. If there is an entry of that very name, it says "*see also*" there.
- Two columns, in the look of the book, at the very end after the bibliography, opened like it and in the contents. A long entry that runs over a column goes on indented. No index if nothing is tagged, and none when only some chapters are exported.
- By itself it has the pages of the whole book, as the bibliography has. The page for exports offers it when there is something in it.

- [ ] Tests first: Review Focus 2 and 4; page numbers read back from the finished PDF; a passage over three pages; a tag inside a footnote that runs over to the next page counts where the note begins; no page number changes by the tags themselves, so that the pages before the index are the same with tags as without; 2,000 tags within the time an export has. Commit.

### Task 8: The index in the Word file

**Files:**
- Modify: `server/clcbook/exports/word_file.py`, `server/clcbook/word/{model,writer}.py`
- Test: `server/tests/unit/test_word_writer.py` and what tests the export

Every tag that the index prints becomes an index mark (XE) with its subheading, a passage one with a bookmark for its range, and pointers "See". At the end stands an index field in two columns that Word builds and updates, in the same way in which the contents do now. What Word cannot do is said in the guide: it prints the page of a footnote without the number of the note, and orders the names by its own rules. Bringing that file in again finds the same marks.

- [ ] Tests first; opened with LibreOffice if the present tests do so. Commit.

### Task 9: Facts of a record

**Files:**
- Modify: `server/clcbook/subjects/{store,routes}.py`, `server/clcbook/exports/everything.py`, `web/src/screens/Person.tsx`, `web/src/subjects/*`
- Create: `web/src/subjects/Facts.tsx`
- Test: beside each, `web/e2e/people.spec.ts`

**Interfaces:**
- Produces: `facts` of a record: `{"story": str, "rows": [{"id", "kind", "words", "from", "to", "source_id", "pages"}]}`, `{}` when there is nothing. `story` at most 100,000 characters, at most 200 rows, `words` at most 500, `pages` at most 100. `from` and `to` are dates in the form that sources use, approximate ones too, or null.

Kinds, each as often as wanted, none required. A person: born, died, role, other. A place: address, in use, used for, other. A thing: date, where it is now, other. The long text is called "Biography", "History", or "Description". A row can name its source, chosen from the library, and the pages; the source is shown as in the library and leads there. They belong to the record as its name does: the same save, versions, drafts, and conflicts. Merging puts the rows of both together and the texts one below the other. The file of everything gets `People and places.txt`, readable without the platform, and no longer says that they are missing.

- [ ] Tests first. An older release that saves such a record would drop nothing it does not know: check what the release with Task 1 does, and say it in the report. Commit.

### Task 10: Family links and mentions on a record's page

**Files:**
- Create: `server/migrations/versions/0011_subject_links.py`, `server/clcbook/subjects/links.py`, `web/src/subjects/{Family,Places}.tsx`
- Modify: `models.py`, `subjects/routes.py`, `Person.tsx`, `everything.py`, `ops/backup/*` if restoring needs it
- Test: beside each

**Interfaces:**
- Produces: table `subject_links` (`from_id`, `to_id`, `kind` in parent, spouse, sibling, other; `words` at most 200; once for each pair and kind); `GET /api/subjects/links`, `POST`, `DELETE`.

A link is stored once and read from both sides: "Parent of" on one page is "Child of" on the other. Only between people. A person cannot be their own parent, directly or over others. "Other" has its own words, such as "godmother of". A relative can be made on the spot. Links follow a merge when read; one that then leads to the same person is not shown. Removing a record leaves its links, which show it as removed. Only what the author writes is stored: nothing is concluded from it.

Below, "Where the book names them": every place by chapter with its words, from `GET /api/tags`, with passing mentions told apart, each leading into the text.

- [ ] Tests first. Commit.
