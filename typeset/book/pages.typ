// The first piece of the book as it would be printed: the chosen page size, facing pages, and
// running heads. Made into pictures for choosing a look, so it has no title page or contents.
#import "text.typ": *

// The margins of each page size, and the size of its type against that of 6 by 9.
#let sizes = (
  "6x9": (inside: 0.875in, outside: 0.625in, top: 0.8in, bottom: 0.8in, type: 1),
  "5.5x8.5": (inside: 0.8in, outside: 0.575in, top: 0.75in, bottom: 0.75in, type: 0.96),
  "7x10": (inside: 1.05in, outside: 0.8in, top: 0.95in, bottom: 0.95in, type: 1.07),
)
#let (type, ..margin) = sizes.at(book.page_size)
#let width = float(sys.inputs.width) * 1in
#let height = float(sys.inputs.height) * 1in
#let piece = book.pieces.at(0, default: none)

// One line of a title, cut off after a word if it does not fit.
#let shortened(title, style) = {
  let room = (width - margin.inside - margin.outside) * 0.85
  let fits(it) = measure(style(it)).width <= room
  if fits(title) { return style(title) }
  let kept = title.split(" ")
  while kept.len() > 1 and not fits(kept.join(" ") + " …") { let _ = kept.pop() }
  // A single word that does not fit is cut off inside it.
  let kept = kept.join(" ")
  while kept != "" and not fits(kept + " …") { kept = kept.clusters().slice(0, -1).join() }
  style(kept + " …")
}

#let running-head = context {
  let number = here().page()
  if number == 1 or piece == none { return }
  let own = title => title.replace(regex("\\s+"), " ").trim()
  let title = own(if calc.even(number) and own(book.title) != "" { book.title } else { piece.title })
  let side = if look.head-side == center { center } else if calc.even(number) { left } else { right }
  set text(font: look.display)
  align(side, shortened(title, look.head))
}

#let foot = context {
  let side = if look.side == center { center } else if calc.even(here().page()) { left } else { right }
  align(side, folio)
}

#show: setting.with((
  body: look.page.body * type,
  note: look.page.note * type,
  pitch: page-pitch * type,
  quote-inset: 1.6em,
))
#set page(
  width: width,
  height: height,
  margin: margin,
  binding: left,
  header: running-head,
  header-ascent: 35%,
  footer: foot,
  footer-descent: 35%,
)

#if piece != none { piece-page(piece, 0, 0.55in, 1.25em) }
