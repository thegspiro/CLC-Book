# Stage 1, Part 3c: Footnotes in the Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The writer presses Cite, chooses a source, types a page, and has a numbered footnote; or holds the place until a source is found; or explains something in a note of their own.

**Architecture:** Two new inline nodes in the text, `footnote` and `sourceNeeded`, checked alike by the browser's schema and `document.py`. Numbers are never stored: the page counts the nodes. The words of a note come from the formatter in `citations/`, which gets all notes of the chapter in order. What the Sources area needs to know (who cites what, which claims still need a source) is read from the texts when asked for, so nothing can disagree with them.

**Tech Stack:** That of parts 1, 2 and 3a. No new dependency and no migration.

**Spec:** `docs/superpowers/specs/2026-12-27-clc-book-platform-design.md`, "Footnotes and bibliography", "Write", "Look and feel".

## Global Constraints

- The Global Constraints of parts 1 and 2 hold: tests first, widths 390, 820 and 1280, 44-pixel targets, three schemes, nothing by color alone, no style attributes, the CSP unchanged, errors as `{"error": code}` with plain words in `web/src/messages.ts`, request bodies that forbid unknown keys.
- A written word is never lost: neither by Undo, cut and paste, a restore, a move in the outline, a refused save, nor by a page of an older release.
- The repository is public. Everything in code, tests and pictures is made up. Never look at or mention the manuscript.
- Words on screen: "Cite a source", "Source needed", "Explanatory note", "Footnote 3", "How it will print". Never "node", "locator", "attribute", or "citation key".
- New code goes into files of its own under `web/src/writing/notes/`. `Write.tsx`, `markLook.ts`, `desks.ts` and `typedAhead.ts` get only the lines that connect it. No restructuring of them.
- Comments say why, in the short plain sentences of the code that is there.

## The shape, exactly

```ts
interface Footnote     { type: "footnote";     attrs: { id: string; unsure: boolean; parts: Part[] } }
interface SourceNeeded { type: "sourceNeeded"; attrs: { id: string; note: string } }
type Part =
  | { type: "words"; content: { type: "text"; text: string; marks?: { type: "bold" | "italic" }[] }[] }
  | { type: "source"; source_id: number; locator: { type: LocatorType; value: string } | null; prefix: string; suffix: string };
type LocatorType = "page" | "time" | "chapter" | "section" | "number" | "volume";
```

- Both may carry `marks`, as `stop` does, and stand wherever `stop` may, in headings too.
- `id`: 12 of a-z and 0-9, and no two of these nodes in a text share one.
- `parts`: 1 to 20. A `words` part has at least one text node, none empty. All words of one note together: at most 10,000 characters. `prefix` and `suffix`: at most 500. `locator.value`: 1 to 100, not only spaces. `source_id`: a whole number from 1 to 2^53 - 1; whether the source exists is not checked, so a save is never refused for it.
- `note`: at most 2,000.
- Exact keys, as everywhere in `check()`. `unsure` is a real boolean.

## Review Focus

1. **A footnote cut in one chapter and pasted into another, or copied twice.** All of it goes along, the copy gets its own id, both chapters number right. (Task 2)
2. **A page opened before the update meets a text with footnotes.** It says that it cannot show the text and saves nothing over it. (Task 2)
3. **A source removed, or never there, but still cited.** The note still prints what it can, and the panel says what is wrong in plain words. (Task 3)
4. **Fifty footnotes in a long chapter while typing.** No key takes longer than before; notes are formatted when typing rests. (Task 3)
5. **The line drops while a new source is being made from the Cite dialog.** What was typed stays, the place in the text stays, and there is one source, not two. (Task 4)

## Decisions

- **Numbers** in the text are drawn by a CSS counter on the chapter, so they can't be wrong and cost nothing. The panel, the list, and names for screen readers count the nodes.
- **Words in footnotes** are not in the word count.
- **The list of notes** stands under the text, after a short line, as in the approved drawing, and prints with it. Pressing a number in the text goes to its details, pressing one in the list goes to its place in the text.
- **Copying to other programs** puts the number in brackets, such as [3], at the place and the notes below, each on a line. Within the platform the whole note goes along. A Source needed mark leaves nothing outside.
- **An unsure note** (from the Word import) is shown with a question mark after its number and says "Not checked yet". "This is right" clears it. Nothing else changes it.
- **Deleting** a footnote: Backspace selects it first, a second press removes it. A stop goes with the caret as before.
- **Shortcut:** Ctrl+Alt+F (Cmd+Option+F) opens "Cite a source", as Word has it for a footnote.
- **Cite in Editing and Focus:** Focus keeps only the shortcut. In Editing the button is there with the mark buttons, as claims are found while reading.
- **A Source needed mark is not one of the three private marks.** It is counted and listed with them in Editing, but it has its own node, because it holds the place of a footnote.

---

### Task 1: The server knows footnotes

**Files:** Modify `server/clcbook/writing/document.py`, `view.py`, `routes.py`, `schemas.py` (or where `MarksOut` is), `server/clcbook/word/pieces.py` (`note_words`, about line 61, reads `part["content"]` on every part and fails on a source part), `shared/writing/cases.json`, `web/src/api/types.ts` (only the new answer); tests beside those that are there.

**Interfaces produced:**
- `document.check()` accepts the shape above and nothing else.
- `document.footnotes(doc) -> list[Node]`: the attrs of the footnotes in text order, each a plain dict as the formatter takes it.
- `document.with_new_ids` gives both nodes new ids; `without_private` keeps both nodes and empties `sourceNeeded.note`; `plain_text` and the word count skip both.
- `GET /api/notes` for whoever may read `/api/marks` → `{"pieces": [{"id", "revision", "cited": [{"source_id", "count", "heading_id"}], "needed": [{"id", "note", "excerpt", "heading_id"}]}]}`, in outline order, trash left out; `cited` once for each source and section (`heading_id` null before the first heading); `excerpt` is the end of the sentence before the mark, at most 80 characters.

- [ ] Tests first: every limit just inside and just outside; unknown keys; a shared id; both nodes in a heading, a list, a quotation; random texts with both; ids after copying a chapter; a move, split, join and undo in the outline keep every note byte for byte; a restore of a version with notes; the route for each role; a text of 300 footnotes in under 0.2 s.
- [ ] `shared/writing/cases.json` gets the same cases, so that both sides are held to them.
- [ ] Implement, run server tests, ruff, mypy. Commit.

### Task 2: The editor knows footnotes

**Files:** Create `web/src/writing/notes/{nodes.ts,numbers.ts,clipboard.ts}` with tests. Modify `schema.ts`, `repair.ts`, `copyWords.ts`, `compare.ts`, `Changes.tsx`, `paste.ts`/`makeEditor.ts` (clipboard), `keys.ts`/`commands.ts` (Backspace, Delete, arrows), `sampleText.ts`, `styles.css` (a section of its own at the end, and the print rules), `web/e2e/write.spec.ts` (random steps get both nodes).

**Interfaces produced:**
- `Footnote`, `SourceNeeded` (Tiptap nodes); `notesOf(doc: Node): { pos: number; number: number; attrs: FootnoteAttrs }[]`; `noteAt(state: EditorState): { kind: "footnote" | "sourceNeeded"; pos: number; attrs } | null`, the one that is selected or directly before the caret.
- Commands `insertFootnote(editor, parts, unsure?)`, `insertSourceNeeded(editor)`, `changeNote(editor, id, attrs)`, `removeNote(editor, id)`; each is one step of Undo, and `insert…` keeps the caret after the new node.

- [ ] Tests first: Review Focus 1 and 2; equality with `cases.json`; Undo of each; two ids alike after a paste; paste from Word keeps doing what it does; copying to another program; a comparison shows a note that was added, removed or changed, with its words, by sign and not by color alone; print shows numbers, and nothing of a Source needed mark; the caret can stand on both sides of a note at the end of a line, in all three widths; the typing speed test with 50 notes.
- [ ] Look: number raised, in the accent of the drawing, a target of 44 pixels on touch without moving the line; the Source needed mark is a small box with a question mark.
- [ ] Implement, all web checks. Commit.

### Task 3: The notes under the text, and their details

**Files:** Create `web/src/writing/notes/{NoteList.tsx,NotePanel.tsx,NeededPanel.tsx,NoteWords.tsx,useNotes.ts}` with tests. Modify `Write.tsx` (connect), `styles.css`, `web/e2e/notes.spec.ts` (new).

**Interfaces produced:** `useNotes(editor, sources): { id, number, runs: Run[], missing: number[], unsure }[]`, formatted 400 ms after the last change and never during a key press; every source is given to the formatter, the removed ones too.

- [ ] The panel as in the drawing: "Footnote 1", the source with its kind and year, the page (with the choice of page, time, chapter, section, number, volume), "How it will print", Change source, Open source, Remove. A note with several parts lists them, with add, move and remove. Words are edited with bold and italic only. Changes go into the text while typing, as one step of Undo for each field.
- [ ] Source needed: the claim, "What you suspect, and where to look", Choose source, Remove mark.
- [ ] Tablet and phone: the same in the sheets that are there.
- [ ] Tests first: Review Focus 3 and 4; the formatter failing to load; a note emptied of all words; two windows; read-only when the chapter is open elsewhere; keyboard and screen reader names; print.
- [ ] Implement, all web checks. Commit.

### Task 4: Cite

**Files:** Create `web/src/writing/notes/{CiteMenu.tsx,SourcePicker.tsx}` with tests. Modify `Toolbar.tsx`, `keys.ts`, `Write.tsx` (connect), `SourceEditor.tsx` only if it needs a property to live in a dialog, `styles.css`, `web/e2e/notes.spec.ts`.

- [ ] The menu as in the drawing, with its three choices and one line on each.
- [ ] Cite a source: a dialog with one field that searches as one types, the sources last used first, arrows and Enter, then the page, then Enter puts the footnote in and the caret after it. "Add a new source" opens the form in the same dialog and returns with it chosen. With nothing found, it offers that with the words typed.
- [ ] Explanatory note puts the note in and goes to its words. Left empty, it is taken out again.
- [ ] The note goes where the caret was, after closing punctuation when the caret is directly before it. With words selected it goes after them and keeps them.
- [ ] Tests first: Review Focus 5; the text changed or was taken over while the dialog was open; Escape at each step leaves everything as it was; the whole by keyboard; a phone with its keyboard open.
- [ ] Implement, all web checks. Commit.

### Task 5: Where cited, and what still needs a source

**Files:** Create `web/src/sources/{Needed.tsx,CitedIn.tsx}` with tests. Modify `screens/Sources.tsx`, `screens/Source.tsx`, the count in Editing's list (`Marks.tsx`, `bookMarks.ts`), `ops/test/book.sh` (its story gets a source, a footnote and a claim), `docs/`.

- [ ] Sources has "Claims that need a source", each with its words, note and chapter, linking to the place. A source says in which chapters it is cited, and Remove says so first.
- [ ] Editing counts and lists them beside the three marks.
- [ ] Tests first, for each role; then implement, all checks and the container tests. Commit.
