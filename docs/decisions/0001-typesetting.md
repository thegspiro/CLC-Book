# 0001: Typesetting with Typst

Date: 2026-12-27. Status: Typst passed the trial. Gabriel's look at the two PDFs is still to come.

## Decision

Use Typst 0.15.2 to make the book's PDFs. LaTeX is not needed for anything the trial asked for.

## What was tried

An invented two-chapter history in two layouts: print-ready (6 × 9 inches with 0.125 inch bleed)
and editing draft (letter, double-spaced, line numbers, draft date). The code is in
`typeset/trial/`. To run it, with Python 3.14:

    pip install -r typeset/trial/requirements.txt
    pytest typeset/trial
    python typeset/trial/build.py OUTDIR

The tests read the finished PDFs, not Typst's own records. Every page of both PDFs was also
turned into an image and looked at.

## What passed

- A footnote of more than 400 words breaks across two pages and every word of it is printed.
- Footnote numbers start again at 1 in each chapter.
- Index page numbers match the pages where the words landed, in both layouts. This covers a
  single page, a range (8–9), a mark inside a footnote (5n3), a "see" entry, subheadings, a
  repeat on one page printing once, an italic page for a photo, and sorting that ignores case.
- Chapters open on right-hand pages, and the pages left blank for that carry no heading or number.
  Pages that a footnote or photo spills onto after a chapter's last line keep theirs.
- Trim and bleed boxes are correct. One photo runs off the top and both sides of the page.
- All three photos are placed at 300 dpi in grayscale. The draft shows a labeled box instead.
- Literata is embedded, and no other font. Its variable files work, including bold.
- Building the same input twice gives the same file, byte for byte.

## Build time

About 0.35 seconds for both layouts, including starting Python and drawing the photos. A
stress copy with chapter 1 repeated 30 times built in 2.0 seconds (303 pages, print) and 1.4
seconds (242 pages, draft), with no warnings. Measured on a 4-core x86-64 cloud machine, not
on the Unraid server.

## What needed a workaround

- **The index is our own code** (`index.typ`, about 110 lines). Typst has no built-in index.
- **Marks inside footnotes.** A mark cannot tell that it is in a footnote, so the footnote
  layout records its number while it is being set.
- **The photo that bleeds** is positioned by hand from the margins, which differ between left
  and right pages. The running head is switched off on its page.
- **Blank pages** before a chapter. The header and footer are switched off on the page break
  itself, so only the page Typst inserts loses them. A first version worked the blank pages out
  from where each chapter's text ended, and wrongly stripped the number and heading from a page
  holding the rest of a long footnote. A test now covers that.
- **Silent problems.** Typst only warns about a missing font or a layout that does not settle.
  The build treats every warning as an error.

## Limits to remember

- **A missing character is silent.** If Literata has no glyph for a character (Chinese, for
  example), Typst prints an empty box and gives no warning. The export check should look for
  this before the real book is built.
- **No PDF/X.** Typst 0.15.2 does not offer it. If the printer requires it, a conversion step
  is needed. No printer's preflight has checked these files yet.
- **Index columns are not balanced** on the last index page: the first column fills first.
  An entry split across pages gets no "continued" line.
- **A photo that bleeds moves to the next page** if it does not fit, which can leave a gap or a
  short page. A long book will need each such page checked by eye.
- Index ranges that overlap are not combined, and a name both in the text and in a note on one
  page prints both (45, 45n3). Part 3 should settle these.

## Not tried

Table of contents, photo index, bibliography, the reading copy layout, and color photos.

## Notes on the trial itself

- The draft date is fixed at 2026-12-27 so that builds repeat exactly.
- The tests build copies holding hidden marker words. `build.py` leaves them out of the PDFs it
  writes for reading, and a test confirms the pages and index are the same either way.
