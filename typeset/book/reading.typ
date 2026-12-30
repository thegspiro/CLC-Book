// The reading copy: letter size and one-sided like the editing draft, but single-spaced, with the
// photos and the name of the book over its pages.
#import "text.typ": *
#import "photos.typ": photo
#import "whole.typ": has-title-page, whole

#let margin = (x: 1.5in, y: 1in)
#let room = (width: 8.5in - 2 * margin.x, height: 11in - 2 * margin.y)

// Not where something opens, whose title stands there.
#let running-head = context {
  let number = here().page()
  let title = title-words(book.title)
  if title == "" or number == 1 { return }
  if query(heading.where(level: 1)).any(it => it.location().page() == number) { return }
  set text(font: look.display)
  align(if look.head-side == center { center } else { right }, shortened(title, look.head, room.width))
}

#set document(title: book.title, author: if book.author == "" { () } else { book.author })
#show: setting.with((
  ..look.draft,
  pitch: reading-pitch,
  quote-inset: 0.4in,
))
#set page(
  width: 8.5in,
  height: 11in,
  margin: margin,
  header: running-head,
  header-ascent: 35%,
  footer: context if not (has-title-page and here().page() == 1) {
    align(center, folio)
  },
  footer-descent: 35%,
)

#whole(
  sizes: look.draft,
  pitch: reading-pitch,
  gap: 1.25em,
  photo: one => photo(one, look.draft, room),
)
