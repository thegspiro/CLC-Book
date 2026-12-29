// Everything that the draft and the book pages share: from the data of a book to its text.
// The words are strings throughout. Nothing here evaluates them or reads them as markup.
#import "looks.typ": bar, draft-pitch, label-of, looks, page-pitch

#let book = json(bytes(sys.inputs.book))
#let look = looks.at(book.look)

// ---------------------------------------------------------------- words

// A word longer than any real one may be divided anywhere, so that it stays inside the page.
#let long-word = regex("[^\\s\u{200b}—–-]{25,}")

#let words(s) = {
  s
    .replace("\t", " ")
    .replace(regex("\r\n|[\r\u{b}\u{c}\u{85}\u{2028}\u{2029}]"), "\n")
    .replace(long-word, found => found.text.clusters().join("\u{200b}"))
}

// A title is one line of words, wherever it was broken.
#let title-words(s) = words(s.replace(regex("\\s+"), " ").trim())
#let titled(s) = if s.trim() == "" { "Untitled" } else { title-words(s) }

#let runs(all) = {
  for run in all {
    if run.t == "text" {
      let it = [#words(run.s)]
      if run.b { it = strong(it) }
      if run.i { it = emph(it) }
      it
    } else if run.t == "br" {
      linebreak()
    } else if run.t == "needed" {
      "[source needed]"
    } else if run.t == "note" {
      footnote(runs(run.runs))
    }
  }
}

// Whether there is anything to print: an empty paragraph would leave a gap or a line number.
#let has-words(all) = all.any(run => run.t in ("note", "needed") or (run.t == "text" and run.s.trim() != ""))

// ---------------------------------------------------------------- pages and paragraphs

// How the text is set. `sizes` has the sizes of the text and the notes, and `pitch`, the
// distance from line to line.
#let setting(sizes, it) = {
  let gap = sizes.pitch - look.cap * sizes.body
  set text(
    font: look.body,
    fallback: false,
    size: sizes.body,
    lang: "en",
    region: "us",
    ..look.features,
  )
  set par(justify: true, leading: gap, spacing: gap, first-line-indent: 1.4em)
  set strong(delta: 0)
  show strong: set text(weight: "bold")
  show emph: it => {
    if look.only-upright == none { return it }
    // Typst's own way to set italics cannot be undone for a single character.
    context {
      set text(style: if text.style == "italic" { "normal" } else { "italic" })
      show look.only-upright: set text(style: "normal")
      it.body
    }
  }

  set footnote.entry(
    separator: line(length: 25%, stroke: 0.5pt),
    clearance: 0.9em,
    gap: 0.55em,
  )
  show footnote.entry: it => {
    let number = counter(footnote).at(it.note.location()).first()
    set text(size: sizes.note)
    set par(leading: 0.55em, spacing: 0.55em, first-line-indent: (amount: 1em, all: true))
    set par.line(numbering: none)
    par[#(str(number) + ". ")#it.note.body]
  }

  set enum(tight: false, spacing: gap, numbering: "1.", full: false, indent: 0.4em, body-indent: 0.6em)
  set list(tight: false, spacing: gap, marker: ([•], [–]), indent: 0.4em, body-indent: 0.6em)
  show quote.where(block: true): it => block(inset: (x: sizes.quote-inset), it.body)

  show heading: set text(font: look.display, size: sizes.body, weight: "regular", hyphenate: false)
  show heading: set par(justify: false, first-line-indent: 0pt, leading: 0.5em)
  show heading: set par.line(numbering: none)
  show heading.where(level: 2): it => block(
    width: 100%,
    above: 2.16em,
    below: 1.2em,
    sticky: true,
    align(look.section-side, (look.section)(it.body)),
  )
  show heading.where(level: 3): it => block(
    width: 100%,
    above: 1.8em,
    below: 1.1em,
    sticky: true,
    align(left, (look.topic)(it.body)),
  )
  it
}

// `gap` is the space around a quote or a list. A list within a list has none of its own.
#let blocks(all, gap) = {
  let apart(it) = if gap == none { it } else { block(width: 100%, above: gap, below: gap, it) }
  for one in all {
    if one.t == "p" {
      if has-words(one.runs) { par(runs(one.runs)) }
    } else if one.t == "h" {
      if has-words(one.runs) { heading(level: one.level + 1, runs(one.runs)) }
    } else if one.t == "quote" {
      apart(quote(block: true, blocks(one.blocks, none)))
    } else if one.t == "list" {
      let items = one.items.map(item => blocks(item, none))
      apart(if one.ordered { enum(..items) } else { list(..items) })
    } else if one.t == "break" {
      block(width: 100%, above: 1.9em, below: 1.9em, sticky: true, {
        set par.line(numbering: none)
        align(look.side, look.ornament)
      })
    }
  }
}

// ---------------------------------------------------------------- openings

#let place-of(index) = label("piece-" + str(index))

#let folio = text(font: look.display, ..look.folio, context counter(page).display())

// The top of the page on which a piece opens. `drop` is the space above it.
#let opening(label-text, title, drop) = {
  v(drop)
  if look.side == left { bar }
  if label-text != none { block(below: 1.82em, (look.label)(label-text)) }
  if title != "" { block((look.title)(title-words(title))) }
  if look.after-title != none { block(above: 1.3em, look.after-title) }
}

#let piece-page(piece, index, drop, gap) = {
  let label-text = label-of(piece)
  let part = piece.kind == "part"
  show heading.where(level: 1): block(width: 100%, below: 3.36em, {
    set align(look.side)
    opening(label-text, piece.title, if part { drop + 1.8in } else { drop })
  })
  // What the list of chapters beside a PDF shows.
  let name = if part {
    label-of(piece) + ". " + titled(piece.title)
  } else if label-text != none {
    str(piece.number) + ". " + titled(piece.title)
  } else { titled(piece.title) }
  counter(footnote).update(0)
  [#heading(level: 1, name)#place-of(index)]
  blocks(piece.blocks, gap)
}
