// The photos in a text, and the list of them. A photo has its number as a mark: see index.typ.
#import "text.typ": book, look, mark, only-lead, runs, say

// By the number of each, as a string.
#let photos = {
  let found = (:)
  for piece in book.pieces {
    for one in piece.blocks { if one.t == "photo" { found.insert(str(one.mark), one) } }
  }
  found
}

#let plain(all) = all.map(run => if run.t == "text" { run.s } else { " " }).join(default: "")
#let has-caption(one) = plain(one.caption).trim() != ""
#let has-words(one) = has-caption(one) or one.credit.trim() != ""

// The caption, and after it who the photo is from, smaller.
#let caption-of(one, sizes) = {
  set text(size: sizes.note + 0.5pt, hyphenate: false)
  set par(justify: false, first-line-indent: 0pt, leading: 0.55em, spacing: 0.55em)
  set par.line(numbering: none)
  if has-caption(one) { runs(one.caption) }
  if one.credit.trim() != "" {
    if has-caption(one) { " " }
    text(size: sizes.note - 0.75pt, say(one.credit.trim()))
  }
}

#let gap-above-caption = 0.7em

// More lines than this are not set in the middle, where they are hard to read.
#let most-in-the-middle = 3

// A picture and its words, which stay together. Only words that are longer than a page go on over it.
#let together(one, sizes, picture, width, caption-width, is-long: false) = {
  set align(center)
  set par.line(numbering: none)
  let caption = caption-of(one, sizes)
  let is-tall = measure(width: caption-width, caption).height > (most-in-the-middle + 1) * sizes.note
  let side = if is-tall { left } else if caption-width > width { center } else { look.side }
  block(width: 100%, breakable: is-long, {
    [#metadata(none)#label("photo-" + str(one.mark))]
    mark(one.mark)
    block(above: 0pt, below: if has-words(one) { gap-above-caption } else { 0pt }, sticky: true, picture)
    if has-words(one) { block(above: 0pt, width: caption-width, breakable: is-long, align(side, caption)) }
  })
}

#let apart(it) = block(width: 100%, above: 1.8em, below: 1.8em, it)

// Where a photo is, for a reader who does not see it here.
#let labels = (
  text: none,
  half: "half as wide as the text",
  page: "on a page of its own",
)
#let photo-box(sizes, room, one, lead: none, is-faulty: false) = only-lead(one, lead: lead) + context {
  let label = if is-faulty { "This photo could not be read" } else { labels.at(one.size) }
  let box = block(width: 100%, height: 1.6in, stroke: 0.75pt, inset: 12pt, {
    set par(justify: false, first-line-indent: 0pt, leading: 0.55em)
    set text(font: look.display, size: sizes.note + 0.5pt)
    align(center + horizon, {
      strong[PHOTO]
      if label != none { linebreak() + label }
    })
  })
  let height = measure(width: room.width, caption-of(one, sizes)).height + 1.9in
  apart(together(one, sizes, box, room.width, room.width, is-long: height > room.height))
}

// How high these are at the foot of a page, with the line over them: see setting() in text.typ.
#let height-of-notes(notes, sizes, room) = {
  if notes.len() == 0 { return 0pt }
  let set-one(note) = {
    set text(size: sizes.note)
    set par(leading: 0.55em)
    [000. ]
    runs(note.runs)
  }
  let each = notes.map(note => measure(width: room.width, set-one(note)).height)
  each.sum() + (1em + 0.55em * notes.len()).to-absolute()
}

// As large as its place allows. `room` is what there is between the margins of a page. `lead` is what
// stands before a photo with a page of its own and goes with it, as no words follow.
#let photo(sizes, room, one, lead: none) = {
  if one.path == none { return photo-box(sizes, room, one, lead: lead, is-faulty: true) }
  context {
    // With the space below it, which counts only if something follows.
    let of-lead = if lead == none { 0pt } else {
      measure(width: room.width, lead.body + block(height: 0pt)).height
    }
    let left = room.height - of-lead
    if lead != none {
      // Notes that take more than half of it go on over the page.
      left -= calc.min(left / 2, height-of-notes(lead.notes, sizes, room))
    }
    let room = (width: room.width, height: left)
    let is-page = one.size == "page"
    let widest = if one.size == "half" { room.width / 2 } else { room.width }
    let tallest = if is-page { room.height } else { room.height * 2 / 3 }
    let shape = one.width / one.height
    let gap = gap-above-caption.to-absolute()
    let height-of(width) = if has-words(one) {
      measure(width: width, caption-of(one, sizes)).height + gap
    } else { 0pt }
    // As wide as the photo, but not so narrow that the words make a column.
    let caption-width(width) = {
      let its = calc.max(width, room.width / 2)
      if height-of(its) > tallest / 3 { room.width } else { its }
    }
    // Longer words leave less for the photo, and a narrower photo makes the words longer.
    let least = calc.min(1.5in, widest / shape)
    let width = calc.min(widest, tallest * shape)
    let words-width = width
    for _ in range(4) {
      words-width = caption-width(width)
      let height = calc.max(least, tallest - height-of(words-width))
      width = calc.min(widest, height * shape)
    }
    let is-long = width / shape + height-of(words-width) > room.height
    let extent = (width: width, height: width / shape)
    let picture = if book.at("pictures_left_out", default: false) { block(..extent) } else { image(
      one.path,
      ..extent,
      alt: if has-caption(one) { plain(one.caption).trim() } else { "Photo" },
    ) }
    let it = together(one, sizes, picture, width, words-width, is-long: is-long)
    if not is-page or is-long { only-lead(one, lead: lead) + apart(it) } else if lead != none {
      colbreak(weak: true) // with long notes it could be low enough for the page before
      block(width: 100%, height: room.height + of-lead, breakable: false, {
        lead.body
        block(width: 100%, height: room.height, align(horizon, it))
      })
    } else {
      // The text before it runs on to the end of its page, and that after it goes on behind it.
      place(top, float: true, clearance: 0pt, block(width: 100%, height: room.height, align(horizon, it)))
    }
  }
}

// Where each is in the finished pages, in the order in which they come: its number and its page. A
// photo with a page of its own can come after words that stand behind it in the text.
#let photo-places() = {
  query(<mark>)
    .filter(it => str(it.value) in photos)
    .map(it => (it.value, it.location().position().y.pt(), counter(page).at(it.location()).first()))
    .sorted(key: ((_, y, page)) => (page, y))
    .map(((number, _, page)) => (number, page))
}

// A line for each photo, given where they are. `line` makes one of its words and its page.
#let photo-lines(places, line) = for (number, page) in places {
  let one = photos.at(str(number))
  line(runs(one.listed), page, label("photo-" + str(number)))
}
