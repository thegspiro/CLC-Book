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

### Tasks 5 to 10

Their full text is added to this plan when Tasks 1 to 4 are reviewed, as it depends on what they show:

- **5. Find mentions:** every place where a record's names stand untagged, in the whole book, with a yes or a no for each; "no" is remembered for that place.
- **6. Index marks from the Word file become records and tags**, from their places in the named version "From the Word file", shown first and brought in with one press.
- **7. The index in the PDF:** two columns, letters, subheadings, ranges, pointers, note numbers (45n3), the same look as the book; also exported alone with the pages of the whole book; in the checks: records without a name that sorts, tags of removed records.
- **8. The index in the Word file**, as one that Word can update.
- **9. Facts of a record:** what the table under "Research pages" names, each with a source and approximate dates.
- **10. Family links**, both ways, and the page of a record with every passage that mentions it.
