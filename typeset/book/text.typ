// Everything that the draft and the book pages share: from the data of a book to its text.
// The words are strings throughout. Nothing here evaluates them or reads them as markup.
#import "looks.typ": bar, draft-pitch, label-of, looks, page-pitch

#let book = json(bytes(sys.inputs.book))
#let look = looks.at(book.look)

// ---------------------------------------------------------------- words

// The string in pieces, each with whether it matches the pattern.
#let split(s, pattern) = {
  let pieces = ()
  let at = 0
  for found in s.matches(pattern) {
    pieces.push((s.slice(at, found.start), false))
    pieces.push((found.text, true))
    at = found.end
  }
  pieces + ((s.slice(at), false),)
}

#let address = regex("(?:https?://|www\\.)\\S+")

// Typst divides long words with a hyphen, and addresses after their signs. Only what it would
// not divide, and what is longer than any word, may be divided here. The places are held by
// U+200B until say() puts an empty box there: as a character it would be in the file,
// where a search meets it.
#let may-break = "\u{200b}"
#let stretch = regex("[\\p{L}\\p{M}\\p{N}]{31,}|[^\\s\\p{L}\\p{M}\\p{N}\u{200b}]{31,}")
#let stuck = regex("(?:[^\\s\u{200b}—–/?-]|[/?–-]\\p{N}){36,}")
#let sign = regex("[^\\s\\p{L}\\p{M}\\p{N}\u{200b}]")

#let divided(s) = {
  s
    .replace(stretch, found => found.text.clusters().join(may-break))
    .replace(sign, found => found.text + may-break)
}

#let words(s) = {
  let s = s
    .replace("\t", " ")
    .replace(regex("\r\n|[\r\u{b}\u{c}\u{85}\u{2028}\u{2029}]"), "\n")
  if not s.contains(stuck) and not s.contains(stretch) { return s }
  split(s, address)
    .map(((it, is-address)) => {
      if not is-address {
        it.replace(stuck, found => divided(found.text)).replace(stretch, found => divided(found.text))
      } else if it.contains(stretch) { divided(it) } else { it }
    })
    .join()
}

// Years such as 1897–1898 stay on one line, in a box: a character that forbids the division
// would be in the file, where a search meets it. What is too long for years is left alone.
#let range = regex("[^\\s—–-]*\\p{N}(?:–\\p{N}[^\\s—–-]*)+")

// The words as content. A note that follows them goes into the box of the years it stands on,
// because a line can end after a box.
#let placed(s, note: none) = {
  if not s.contains(range) and not s.contains(may-break) { return [#s#note] }
  let pieces = split(s, address).map(((it, is-address)) => {
    if is-address { ((it, false),) } else { split(it, range) }
  }).join().filter(((it, _)) => it != "")
  for (index, (it, is-range)) in pieces.enumerate() {
    let boxed = is-range and it.len() <= 40
    let it = it.split(may-break).join(box())
    if index + 1 == pieces.len() { it += note }
    if boxed { box(it) } else { it }
  }
}

#let say(s, note: none) = placed(words(s), note: note)

// A title is one line of words, wherever it was broken.
#let title-words(s) = s.replace(regex("\\s+"), " ").trim()
#let title-of(piece) = if piece.title.trim() == "" { "Untitled" } else { piece.title }

// A title in its style. It is set larger than the text and without hyphens, so each word is
// measured, and only one that is wider than the line may be divided.
#let fitted(style, title) = layout(room => {
  let is-wide(it) = measure(style(it)).width > room.width
  let cut(word) = {
    let it = word.replace(regex("[\\p{L}\\p{M}\\p{N}]+"), found => {
      if is-wide(found.text) { found.text.clusters().join(may-break) } else { found.text }
    })
    // An address of short words is divided by Typst.
    if it == word and word.starts-with(address) { return word }
    it.replace(sign, found => found.text + may-break)
  }
  let each = title-words(title).split(" ").map(word => if is-wide(word) { cut(word) } else { word })
  style(placed(each.join(" ")))
})

// In a heading, `aside` keeps its notes out of the bookmark: Typst takes no words for that from
// what it can only make in its place.
#let runs(all, aside: it => it) = {
  let last = " " // the character before, and nothing needs a space at the beginning
  for (index, run) in all.enumerate() {
    let after-text = index > 0 and all.at(index - 1).t == "text"
    if run.t == "text" {
      let next = all.at(index + 1, default: (t: none))
      let it = say(run.s, note: if next.t == "note" { aside(footnote(runs(next.runs))) })
      // Only what the formatter of citations writes has these.
      if run.at("sc", default: false) { it = smallcaps(it) }
      if run.at("sup", default: false) { it = super(it) }
      if run.at("sub", default: false) { it = sub(it) }
      if run.b { it = strong(it) }
      if run.i { it = emph(it) }
      if run.s != "" { last = run.s.clusters().last() }
      it
    } else if run.t == "br" {
      last = " "
      linebreak()
    } else if run.t == "needed" {
      // As in the Word file.
      if last.trim() != "" { " " }
      "[source needed]"
    } else if run.t == "note" and not after-text {
      aside(footnote(runs(run.runs)))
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
  // Typst's own way to set italics cannot be undone for a part of them.
  show emph: it => context {
    set text(style: if text.style == "italic" { "normal" } else { "italic" })
    if look.only-upright == none {
      it.body
    } else {
      show look.only-upright: set text(style: "normal")
      it.body
    }
  }
  // The number of a note is not one of the words it follows.
  show footnote: set text(weight: "regular", style: "normal")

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
      if has-words(one.runs) { heading(level: one.level + 1, runs(one.runs, aside: it => context it)) }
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
  if title != "" { block(fitted(look.title, title)) }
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
    label-of(piece) + ". " + title-words(title-of(piece))
  } else if label-text != none {
    str(piece.number) + ". " + title-words(title-of(piece))
  } else { title-words(title-of(piece)) }
  counter(footnote).update(0)
  [#heading(level: 1, name)#place-of(index)]
  blocks(piece.blocks, gap)
}
