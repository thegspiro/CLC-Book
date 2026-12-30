# Stand-in Names Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A file of the book can have published names in place of the real names of people.

**Architecture:** `exports/stand_ins.py` takes the chosen pieces and the records, and gives copies of both with the names changed, plus what it could not change. Everything after it (`to_book`, the index, Typst, Word) works on the copies and knows nothing of it.

**Tech Stack:** That of stage 2. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-30-stand-in-names-design.md`

## Global Constraints

- Those of `2026-12-30-stage-2-people-and-index.md` hold. The repository is public: every name in code, tests, and commits is made up.
- No saved text is ever rewritten. What the ORM has loaded is not touched: copies are new objects outside the session.
- Migration `0012`, which only adds, can run twice, and refuses a downgrade that would discard something.
- A page that was open before the update says nothing of published names. Its saves keep them, and its exports have published names if anybody has one.

## Review Focus

1. **A tag that covers only part of a name**, or "John" and "Smith" tagged apart, or half of a name in bold: the whole name changes once, and the index loses no place. (Task 2)
2. **Somebody else's name inside a passage about the person**: "John Jones", tagged as himself, stays John. (Task 2)
3. **Two records merged** where only one has a published name: the name is not lost. (Task 1)
4. **A real name that is hidden in the file**: Word's index marks, a pointer in the index, the file's name. (Task 3)
5. **"the Smiths", "SMITH", "J. P. Smith"**: they change too. (Task 2)

---

### Task 1: The published name on a record

**Files:** Create `server/migrations/versions/0012_published_names.py`, `test_published_names_migration.py`. Modify `models.py`, `subjects/{store,routes,in_words}.py`. Test `test_subjects.py`, `test_in_words.py`.

**Produces:** `Subject.published`, `SubjectVersion.published`: `String(300)`, not null, default `""`. An other name may have `"published": str`, stored only if not empty. `BookLayout.names_note`: `String(300)`, not null, default "Some names in this book have been changed." `Content.published: str | None` (None leaves it, and that of each other name, as it was). Only a person can have one: else `bad_subject`. Merging: the one that stays keeps its own or takes the other's; the name that is added keeps its stand-in.

- [ ] Tests first, implement, ruff, mypy, commit.

### Task 2: Changing the names

**Files:** Create `server/clcbook/exports/stand_ins.py`, `server/tests/unit/test_stand_ins.py`. Modify `subjects/names.py`.

**Produces:**
- `names.parts(name) -> tuple[str, str, str]`: first names, last name, suffix.
- `stand_ins.forms(subject) -> dict[str, str]`: each way to say the real name, and what is printed.
- `stand_ins.change(entries, subjects, refused) -> Changed`, with `entries`, `subjects` (copies), `left: list[Left]`, `is_changed`.

A place is changed for a person if a tag for them is on any of it, or it is in a passage tagged for them and no other tag for a name is on it. The longest name wins. The new words go where the tag is.

- [ ] Tests first: Review Focus 1, 2, 5; footnotes; that what was given is not changed. Implement, commit.

### Task 3: Exports with it, and the checks

**Files:** Modify `exports/{book,draft,routes,typesetting,word_file}.py`, `word/writer.py`, `typeset/book/draft.typ`, `writing/mentions.py`. Test `test_book.py`, `test_exports.py`, `test_word_file.py`.

**Produces:** `names: "published" | "real" | None` in the body of `POST /exports` and `/exports/checks`, in `scope`, and in `ExportOut`; None in an answer if nobody has a published name. `ChecksOut.published: int`. `Book["names_note"]: str`. Checks `name_untagged`, `name_out_of_reach`, `stand_in_missing`, `source_names_person`, `relative_unchanged`, `stand_in_taken`. Find mentions looks for the first and the last name alone too of whoever has a published name.

- [ ] Tests first: Review Focus 4, with the real name looked for in every part of the .docx and every page of the PDF. Implement, commit.

### Task 4: The screens

**Files:** Modify `web/src/subjects/*`, `web/src/exports/*`, `screens/Export.tsx`, `writing/tags/TagPanel.tsx`, `docs/install.md` if it tells of updates. Test beside each, and `web/e2e/stand-ins.spec.ts`.

"Published name" below the name of a person; "Stand-in" beside each other name once there is a published name. On the Export screen "Names in this file": "Published names", "Real names". In the look: "Note about changed names".

- [ ] Tests first; three widths and three schemes looked at; axe. Commit.
