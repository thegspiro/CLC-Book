# Stage 1: The Word Engine

**Goal:** Read a Word file into chapters, footnotes, and pictures without losing a word, say what was uncertain, and write chapters out as a Word file with real footnotes.

**Limits:** Functions in `server/clcbook/word/` only. No screen, route, table, migration, or new dependency. The import and export screens come later and call this.

**Spec:** "Word files" and "Bringing in your Word file" in `docs/superpowers/specs/2026-12-27-clc-book-platform-design.md`.

## Decisions

- **The reader is our own, not Pandoc.** The design named Pandoc. It gives no way to get index marks, picture credits, or the target of "see page 43", and it says little about what it left out. Those are most of the work here. A .docx is a zip of XML, which Python reads without help. This also saves a large program in the image.
- **The text schema does not change.** Pictures, index marks, and links have no node yet, so they stand beside the text, each with a `Place`: which paragraph, and how many characters into it. The import stores them or turns them into nodes when those exist.
- **Nothing goes missing without a word.** What a text cannot hold (tables, text boxes, comments, underlining) is kept as plain words where that is possible, and always reported as a `Doubt`. What the book makes for itself (contents, index, bibliography) is reported as a `LeftOut`, with its words.
- **Footnotes stay as typed,** as `words` with `unsure` true. Matching them to sources needs the source library and belongs to the import.
- **The writer does not format citations.** It is given each finished footnote, so the one formatter stays the only one.

## What the reader decides

| In the file | Becomes |
| --- | --- |
| The highest heading level in use | A piece. If some of these are numbered, those are the chapters, and the others are front or back pages by where they stand. If none is numbered, familiar names such as Preface and Appendix decide. |
| An empty numbered heading | A chapter with no title, and a doubt |
| Headings below that | The highest are sections, the rest are topics. At one outline level, the larger letters are the higher heading. |
| Words before the first of these headings | Front pages, one for each heading there |
| A quote style, or an indented paragraph that is not a list | A quotation |
| A line of only `* * *`, `~~`, or similar | A scene break |
| A note that says only "Verify", "Find", "Cite", or `##` | Source needed |
| `##Add picture##`, an instruction between signs | A Come back stop with that note. In the middle of a sentence a blank, `____`, stays. |
| `##Maple##`, other words between signs | The words stay, with a Come back mark on them |
| `##` alone | A Come back stop. Where it stands in for a missing word, a blank stays; `198##` becomes `198_`. |

## Left for later

- **Links in a written file.** "See page 43" is written as those words, because a text has no node for a link yet. The reader reports where each one leads, and page numbers typed by hand, so that nothing is forgotten when it has.
- **Limits.** A file may hold 2,000,000 characters, 32 MB of XML in one part, and 1 GB in all. Beyond that the reader answers `too_big`.

## Files

```
server/clcbook/word/
  model.py    what a book is on its way in or out, and WordError
  package.py  opens the zip safely: sizes, no DOCTYPE, no odd paths
  styles.py   what a style means once those it is based on are counted, and list numbering
  atoms.py    one paragraph as a row of characters and the things between them
  inline.py   goes through the file and gives its paragraphs, fields and notes worked out
  signs.py    the rules for ## and for notes that are only reminders
  parts.py    which paragraphs belong to which piece, captions, and credits
  pieces.py   the text of one piece
  reader.py   read(): the whole file into a book
  writer.py   write(): pieces into a .docx
  templates.py  the page, the styles, and the lists of a written file
server/tests/word_files.py            makes small Word files for the tests
server/tests/unit/test_word_*.py
```

## Tasks, each with its tests first

1. Opening a file safely, and what its styles mean.
2. Paragraphs: bold and italic, breaks, footnotes, index marks, links, tracked changes.
3. The `##` rules.
4. Pieces, headings, quotations, lists, pictures with captions and credits, bibliography, and doubts.
5. The writer, and reading back what it wrote.

A second pair of eyes reviews the whole before the pull request. The real manuscript is tried on the builder's machine only, and nothing from it is written down here.

## What to look at in review

1. A word that is in the file and in none of: texts, notes, captions, credits, bibliography, doubts, left out.
2. A file made to do harm: a zip bomb, an XML entity bomb, deep nesting, a path out of the archive.
3. A text the editor would refuse: every text must pass `document.check`.
4. A written file that Word calls damaged: characters XML forbids, duplicate ids, wrong order of elements.
5. Private marks and notes in a written file.
