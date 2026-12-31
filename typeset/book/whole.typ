// A whole book on letter paper, one-sided: what stands before the pieces and after them. The editing
// draft and the reading copy differ only in what they give to whole().
#import "text.typ": *
#import "index.typ": index-entries, late-marks, pages-of-marks
#import "photos.typ": photo-lines, photo-places, photos

// What is made by itself opens like any other page: the list of photos at the front, and the
// bibliography and the index at the back, if they have entries.
#let made-page(title) = (kind: "page", number: none, title: title, blocks: ())
#let photos-only = book.at("photos_only", default: false)
#let has-bibliography = book.bibliography.len() > 0 and not (book.index_only or photos-only)
#let has-index = book.index.len() > 0 and not (book.bibliography_only or photos-only)
#let has-photo-list = {
  let is-asked = book.at("photo_list", default: false) and not (book.bibliography_only or book.index_only)
  (is-asked or photos-only) and photos.len() > 0
}
#let alone = book.bibliography_only or book.index_only or photos-only
#let pieces = {
  ()
  if not alone { book.pieces }
  if has-bibliography { (made-page("Bibliography"),) }
  if has-index { (made-page("Index"),) }
}
#let has-title-page = book.title_page and not alone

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

#let photo-list-page = made-page("Photo list")
#let number-width = 2.2em

// Between a line of a list and its page. The dots are set from the right, so that those of all lines
// stand under one another.
#let leader = if look.leader {
  h(0.6em) + box(width: 1fr, align(right, repeat(gap: 0.35em, justify: false)[.]))
}

#let contents-line(piece, index) = {
  let part = piece.kind == "part"
  let title = say(title-words(title-of(piece)))
  let line = if part { (look.contents-part)(title) } else { title }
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
  if has-photo-list { contents-line(photo-list-page, "photos") }
  for (index, piece) in pieces.enumerate() { contents-line(piece, index) }
})

// By itself it is told where the photos are, as the index is.
#let photo-list = quiet(context {
  let places = if alone { book.photo_places } else { photo-places() }
  set text(hyphenate: false)
  set par(leading: 0.5em)
  photo-lines(places, (words, page, to) => block(width: 100%, breakable: false, above: 0.95em, below: 0.95em, {
    let it = grid(
      columns: (1fr, 2.4em),
      align: (left, right + bottom),
      par(hanging-indent: 1em, words + leader),
      str(page),
    )
    if alone { it } else { link(to, it) }
  }))
})

#let entries = {
  // Not to both edges: a long address leaves a short line before it, whose words would be torn
  // apart to fill it.
  set par(justify: false, first-line-indent: 0pt, hanging-indent: 0.5in)
  for entry in book.bibliography { par(runs(entry)) }
}

// Tells on which page the piece with this number opens.
#let opens(index, name) = context [#metadata(counter(page).at(place-of(index)).first())#label(name)]

// `photo` sets a photo, `gap` is the space around a quote or a list, and `pitch` the distance from
// line to line.
#let whole(sizes: none, pitch: none, gap: none, photo: none) = {
  // The index alone is told the pages, which it has no text to find in.
  let index = quiet(context {
    let pages = if alone { book.index_pages } else { pages-of-marks() }
    index-entries(pages, size: sizes.body)
  })
  let opened(piece, index) = piece-page(piece, index, 0.4in, gap, photo: photo)

  // By itself it has the numbers of the pages that it has in the whole book.
  if alone { counter(page).update(book.first_page) }
  let parts = ()
  if has-title-page { parts.push(title-page) }
  if has-title-page and names-note.trim() != "" { parts.push(note-page) }
  if book.contents and not alone { parts.push(contents) }
  if has-photo-list { parts.push(opened(photo-list-page, "photos") + photo-list) }
  for (index, piece) in pieces.enumerate() { parts.push(opened(piece, index)) }
  if has-index { parts.last() += index }
  if has-bibliography { parts.at(if has-index { -2 } else { -1 }) += entries }
  parts.join(pagebreak())

  if has-bibliography { opens(pieces.len() - if has-index { 2 } else { 1 }, "bibliography-page") }
  if has-index {
    opens(pieces.len() - 1, "index-page")
    context [#metadata(pages-of-marks())<index-pages>]
    context [#metadata(late-marks(1in + 0.9 * pitch, 2.5in))<late-marks>]
  }
  if has-photo-list and not alone {
    opens("photos", "photo-list-page")
    context [#metadata(photo-places())<photo-places>]
  }
  // Not the page of this place: a long note can go on after it.
  let before = if alone { book.first_page - 1 } else { 0 }
  context [#metadata(counter(page).final().first() - before)<pages>]
}
