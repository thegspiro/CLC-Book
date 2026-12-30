# Suggested Edits Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Someone's edits, made in Word with tracked changes, come into the book as suggestions, and Gabriel accepts or rejects each one in the Editing view.

**Architecture:** A suggestion is a mark on the original words that holds the words proposed in their place. The original words stay the text until a suggestion is accepted, so word counts, search, versions, and exports do not know of suggestions at all.

**Tech Stack:** That of stage 1. No new dependency and no migration.

**Spec:** `docs/superpowers/specs/2026-12-27-clc-book-platform-design.md`, "Suggest replacement wording". It stood in the stage "Other people"; Gabriel moved this part of it up on 2026-12-30. Writing suggestions in the platform itself stays in that stage.

## Global Constraints

- The Global Constraints of stage 1, parts 1, 2 and 3c hold: tests first, widths 390, 820 and 1280, 44-pixel targets, three schemes, nothing by color alone, no style attributes, the CSP unchanged, errors as `{"error": code}` with plain words in `web/src/messages.ts`, no text of the book in logs or errors.
- The repository is public and the platform holds real writing about living people. Everything in code, tests, and commit texts is made up. The manuscript is never quoted or described.
- No writing is lost: nothing that a Word file holds, before or after its tracked changes, disappears without being said.
- Words on screen: "Suggested change", "Accept", "Reject". Never "tracked change" outside the import, nor "mark", "node", or "diff".

## Review Focus

1. **The words under a suggestion were changed** by typing, by find and replace, or in another window. The suggestion must never overwrite what was written since. (Tasks 1 and 3)
2. **A footnote, a stop, a tag, or a private mark stands among the replaced words.** Accepting keeps it. (Task 3)
3. **Rejecting everything gives exactly the text before the tracked changes; accepting everything gives exactly the text after them.** (Tasks 2 and 3)
4. **Reviewers, PDFs, and Word files** never contain a suggestion. (Task 1)
5. **A chapter with 400 suggestions** stays quick to type in. (Task 3)

## What everyone can rely on

```json
{"type": "suggestion", "attrs": {"id": "a1b2c3d4e5f6", "by": "Editor", "was": "recieve", "words": [{"type": "text", "text": "receive"}]}}
```

- It is a mark on text nodes, beside bold, italic, private marks, and tags; also on the text nodes inside a footnote. ProseMirror may give it to a hardBreak, stop, or note that stands inside, and that is allowed.
- `id`: 12 characters. Wherever the same id stands the other attributes agree. One text node has at most one suggestion.
- `by`: who suggested it, at most 100 characters, may be "". `was`: 1 to 20,000 characters. `words`: text nodes with bold and italic only, together at most 20,000 characters; `[]` means that the words are to go.
- **It is live** if the text nodes with its id stand in one paragraph, heading, or part of a footnote, with no other text and no hardBreak between them, and their text joined is exactly `was`. Any other is **stale**: it is allowed in a text, so that no save is refused for it, but it is never shown, counted, or accepted. The browser takes stale ones off with the next change.
- An insertion has no words to stand on, so it stands on the one character before it (or after, at the start of a line), which `words` repeats. What is shown and replaced is only what differs: `was` and `words` without what they have in common at both ends, in letters and in style.

## Decisions

- **The original stands until he accepts.** A PDF made halfway has his own words where he has not decided.
- **The Word import always brings tracked changes in as suggestions.** Until now it took them as accepted and listed each deletion.
- **Only words can be suggested.** Of paragraphs that were added, joined, or divided, and of notes and pictures that were added or deleted with tracked changes, the import keeps what is there and says so in its list of things to check.
- **Suggestions are not copied**, as private marks are not, but words that are cut and pasted, or dragged, keep them.
- **Once a chapter has a suggestion, the release before cannot save it**, as it was with footnotes. The pull request and the guide say so.

---

### Task 1: Suggestions in a text, on the server

**Files:**
- Modify: `server/clcbook/writing/{document,compare,view}.py`, others in `writing/` and `exports/` as far as needed, `shared/writing/*`
- Test: `server/tests/unit/{test_document,test_compare,test_book}.py`, `server/tests/integration/test_outline.py`

**Interfaces — Produces:**
- `document.check` accepts the mark as above, refuses anything else as `bad_text`, and does not refuse a stale one.
- `document.suggestions(doc) -> int`: how many are live. `document.without_suggestions(nodes: list[Node]) -> list[Node]`: inline nodes without them, joined again where only they divided.
- `GET /api/outline/marks`: each piece also has `suggestions: int`. A piece with suggestions and no private marks is in the answer too.
- `without_private` takes them out, in footnotes too. `footnotes()` and all that goes to the formatter has none.
- Moving, splitting, and combining keep each; `put` renames an incoming one whose id is there with other attributes; `with_new_ids` drops none and renames all. A comparison shows no change where only suggestions differ. Counting and find and replace are the same with them as without.

- [ ] Tests first: Review Focus 1 and 4; every rule with one text that breaks it; shared cases for allowed, refused, live, and stale, which the browser's tests use too.
- [ ] Implement, ruff, mypy, these tests. Commit.

### Task 2: Tracked changes in the Word import

**Files:**
- Modify: `server/clcbook/word/{atoms,inline,pieces,reader,signs}.py`, `server/clcbook/transfer/view.py`, `web/src/transfer/*` (one line in the summary, the new kinds in `words.ts`)
- Test: `server/tests/unit/` for the reader, `server/tests/integration/` for imports, beside each web file

**Interfaces:**
- Consumes: Task 1.
- Produces: texts with suggestion marks; the counts of an import have `suggestions`.

How it reads: `w:del` and `w:moveFrom` are read as the text they were (`w:delText`, `w:delInstrText`), with their characters known to be going. The characters of `w:ins` and `w:moveTo` stand between the others, where they have no part in what a line is taken for, nor in any offset. `settle()`, after trimming and after the signs are turned, makes the suggestions: characters going and coming that stand together are one change, up to a character that stays, a break, or a note. Its author is `w:author` of the first.

- An insertion takes its one character from the text that stays; if that character belongs to a change already, both are one. A line with no characters of its own (a paragraph that was added) comes in as plain text with the doubt `added`.
- A paragraph of which all goes stays, all of it under a suggestion with `words: []`.
- A title, caption, credit, or entry of the bibliography cannot hold a suggestion: it keeps the words before the change, with the doubt `change_beside`, whose words are the text after it.
- A note, picture, or index mark inside `w:del` stays, with the doubt `deleted_kept`. A paragraph mark that was added or deleted, where words of the paragraph stay: as the file has it, with the doubt `paragraphs`. A change over the limits: the words before stay, the doubt `change_beside` has the others.
- A file without tracked changes comes out exactly as before.

- [ ] Tests first, on made-up files: Review Focus 3, by accepting and rejecting all in the result and comparing it with the same file saved with its changes accepted and rejected; insertion at the start, middle, and end of a paragraph, beside a footnote, in italics; a change inside a footnote; a `##` beside a change; moved words; a field inside a deletion. The kinds of doubt are listed in `reader.py` and have words on the import screen.
- [ ] Implement, ruff, mypy, these tests and those of the import. Commit.

### Task 3: Accept and reject in the Editing view

**Files:**
- Create: `web/src/writing/suggestions/{suggestion,decide,look,SuggestionBar}.ts*`
- Modify: `web/src/writing/{schema,markLook,repair,compare,bookMarks,Marks}.ts*`, `web/src/screens/Write.tsx` as little as possible, `web/src/styles.css`
- Test: beside each, `web/e2e/suggestions.spec.ts`

**Interfaces:**
- `suggestionsIn(doc) -> Suggestion[]`: the live ones in the order of the text, those in footnotes at the place of their footnote; each `{id, by, note: number | null, from, to, gone, words}`, with `gone` and `words` only what differs. Each block is looked through once (a `WeakMap`, as in `marking.ts`).
- `accept(editor, id)`, `reject(editor, id)`, `acceptAll(editor)`, `rejectAll(editor)`: each one step to undo.

On the page, in the Editing view only: the words that would go are struck through, and the new ones stand after them, underlined. Screen readers hear "suggested to go" and "suggested". In Writing and Focus nothing of it is seen.

Accepting replaces only what differs. The new words take the private marks and tags of those they replace; notes, stops, and breaks among them stay. A paragraph that is empty after its words went is taken out, unless it is the only one or something is left in it; a list item or quotation left empty goes too.

The bar, over the text and in reach while scrolling, is there in the Editing view whenever the chapter has suggestions:
- "Suggested change 3 of 212", what goes and what comes in words (cut in the middle if long), "In footnote 12" where it is so, and who suggested it.
- Previous, Next, Accept, Reject. After a decision the next one is current, and is scrolled to, clear of the bar. With the cursor in a suggestion, that one is current. A decision is spoken by the page's status line.
- "Accept all" and "Reject all" for this chapter behind a menu, each asked once more with the number, in the present dialog.
- When none are left: "No more suggested changes in this chapter", with a link to the next chapter that has some.
- Whoever cannot change the text sees neither bar nor suggestions.

Under the chapters, in "Your marks" of the Editing view: "Suggested changes" with the number in the whole book, and when opened, each chapter that has some with its number.

- [ ] Tests first: Review Focus 1, 2, 3 and 5; undo and redo; cut and paste; copying to other programs; a suggestion of only a space or a comma is still to be seen; the shared cases; axe, three widths, three schemes, by keyboard alone.
- [ ] Implement, lint, types, these tests; look at screenshots. Commit.

### Task 4: Guide, whole check

- [ ] The guide for updating says that a chapter with suggestions needs this release or a later one; the design doc's row and stage say what is there now.
- [ ] Private run on the real file, outside the repository: accept all and reject all agree with the two texts. Nothing of it is written down but counts.
- [ ] Full checks once. Pull request.
