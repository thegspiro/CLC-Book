// The editing draft: letter size, double-spaced, on one side of the paper, with numbered lines.
// The measures are those of the approved sample, typeset/trial/book.typ.
#import "text.typ": *
#import "index.typ": index-entries, late-marks, pages-of-marks

// The bibliography and the index, if they have entries, open like any other page at the back.
#let page-at-the-back(title) = (kind: "page", number: none, title: title, blocks: ())
#let has-bibliography = book.bibliography.len() > 0 and not book.index_only
#let has-index = book.index.len() > 0 and not book.bibliography_only
#let alone = book.bibliography_only or book.index_only
#let pieces = {
  if not alone { book.pieces }
  if has-bibliography { (page-at-the-back("Bibliography"),) }
  if has-index { (page-at-the-back("Index"),) }
}
#let has-title-page = book.title_page and not alone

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

#let quiet(it) = {
  set par(justify: false, first-line-indent: 0pt)
  set par.line(numbering: none)
  it
}

#let title-page = quiet({
  set text(font: look.display, hyphenate: false)
  set align(look.side)
  set par(leading: 0.6em, spacing: 1.2em)
  v(1.3in)
  if look.side == left { bar }
  block(below: 2.4em, fitted(look.book-title, book.title))
  if book.subtitle.trim() != "" { block(fitted(emph, book.subtitle)) }
  if book.author.trim() != "" {
    v(2.4em)
    block(fitted(it => it, book.author))
  }
})

#let names-note = book.at("names_note", default: "")
#let note-page = quiet(block(say(names-note)))

#let number-width = 2.2em

#let contents-line(piece, index) = {
  let part = piece.kind == "part"
  let title = say(title-words(title-of(piece)))
  let line = if part { (look.contents-part)(title) } else { title }
  // Set from the right, so that the dots of all lines stand under one another.
  let dots = align(right, repeat(gap: 0.35em, justify: false)[.])
  let leader = if look.leader { h(0.6em) + box(width: 1fr, dots) }
  let number = if piece.kind == "chapter" and piece.number != none { str(piece.number) }
  block(
    width: 100%,
    breakable: false,
    above: if part { 1.9em } else { 0.95em },
    below: 0.95em,
    sticky: part,
    link(place-of(index), grid(
      columns: if part { (1fr, 2.4em) } else { (number-width, 1fr, 2.4em) },
      align: (left, left, right + bottom).slice(if part { 1 } else { 0 }),
      ..if not part { (number,) },
      par(hanging-indent: 1em, line + leader),
      context str(counter(page).at(place-of(index)).first()),
    )),
  )
}

#let contents = quiet({
  show heading.where(level: 1): block(width: 100%, below: 2.8em, {
    set align(look.side)
    opening(none, "Contents", 0.4in)
  })
  heading(level: 1, outlined: false, "Contents")
  set text(font: look.display)
  set par(leading: 0.5em)
  for (index, piece) in pieces.enumerate() { contents-line(piece, index) }
})

// The space between two lines, and a little more.
#let gap = draft-pitch - look.cap * look.draft.body + 4pt

#let entries = {
  // Not to both edges: a long address leaves a short line before it, whose words would be torn
  // apart to fill it.
  set par(justify: false, first-line-indent: 0pt, hanging-indent: 0.5in)
  for entry in book.bibliography { par(runs(entry)) }
}

// The index alone is told the pages, which it has no text to find in.
#let index = quiet(context {
  let pages = if alone { book.index_pages } else { pages-of-marks() }
  index-entries(pages, size: look.draft.body)
})

// Tells on which page the piece with this number opens.
#let opens(index, name) = context [#metadata(counter(page).at(place-of(index)).first())#label(name)]

// By itself it has the numbers of the pages that it has in the whole book.
#if alone { counter(page).update(book.first_page) }
#{
  let parts = ()
  if has-title-page { parts.push(title-page) }
  if has-title-page and names-note.trim() != "" { parts.push(note-page) }
  if book.contents and not alone { parts.push(contents) }
  for (index, piece) in pieces.enumerate() { parts.push(piece-page(piece, index, 0.4in, gap)) }
  if has-index { parts.last() += index }
  if has-bibliography { parts.at(if has-index { -2 } else { -1 }) += entries }
  parts.join(pagebreak())
}
#if has-bibliography { opens(pieces.len() - if has-index { 2 } else { 1 }, "bibliography-page") }
#if has-index {
  opens(pieces.len() - 1, "index-page")
  context [#metadata(pages-of-marks())<index-pages>]
  context [#metadata(late-marks(1in + 0.9 * draft-pitch, 2.5in))<late-marks>]
}
#context [#metadata(here().page())<pages>]
