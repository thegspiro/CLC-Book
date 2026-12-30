// The editing draft: letter size, double-spaced, on one side of the paper, with numbered lines.
// The measures are those of the approved sample, typeset/trial/book.typ.
#import "text.typ": *
#import "photos.typ": photo-box
#import "whole.typ": has-title-page, whole

#set document(title: book.title, author: if book.author == "" { () } else { book.author })
#show: setting.with((
  ..look.draft,
  pitch: draft-pitch,
  quote-inset: 0.4in,
))
#set page(
  width: 8.5in,
  height: 11in,
  margin: (x: 1.5in, y: 1in),
  header: align(right, text(font: look.display, "Draft of " + book.date)),
  header-ascent: 35%,
  footer: context if not (has-title-page and here().page() == 1) {
    align(center, folio)
  },
  footer-descent: 35%,
)
#set par.line(numbering: n => text(font: look.display, size: 8pt, ..look.line-number, str(n)), numbering-scope: "page")

// The space between two lines, and a little more.
#let gap = draft-pitch - look.cap * look.draft.body + 4pt

#whole(
  sizes: look.draft,
  pitch: draft-pitch,
  gap: gap,
  photo: one => photo-box(one, look.draft, (width: 5.5in, height: 9in)),
)
