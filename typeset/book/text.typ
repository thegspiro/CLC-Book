// Everything that the draft and the book pages share: from the data of a book to its text.
// The words are strings throughout. Nothing here evaluates them or reads them as markup.
#import "looks.typ": bar, draft-pitch, label-of, looks, page-pitch, reading-pitch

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

// A mark for the index has a number and prints nothing. But Typst sets the letters on its two sides
// without what the font has for that pair, and a line that is a little longer can end elsewhere.
// One that may be on the page after the one where its word begins tells how wide that word is.
#let mark(number, late: none) = {
  [#metadata(number)<mark>]
  if late != none { [#metadata((mark: number, width: late))<late>] }
}

// The words as content. A note that follows them goes into the box of the years it stands on,
// because a line can end after a box. Each of the marks has the byte that it stands before, its
// number, and how wide its word is if it may be late. A mark in a box goes behind it, because a line can end before a box too.
#let placed(s, note: none, marks: ()) = {
  if marks.len() == 0 and not s.contains(range) and not s.contains(may-break) { return [#s#note] }
  let pieces = split(s, address).map(((it, is-address)) => {
    if is-address { ((it, false),) } else { split(it, range) }
  }).join().filter(((it, _)) => it != "")
  let put(marks) = marks.map(((_, number, late)) => mark(number, late: late)).join()
  if pieces.len() == 0 { return [#put(marks)#note] }
  let part(from, to) = s.slice(from, to).split(may-break).join(box())
  let start = 0
  for (index, (it, is-range)) in pieces.enumerate() {
    let is-last = index + 1 == pieces.len()
    let note = if is-last { note }
    let end = start + it.len()
    let here = marks.filter(((at, ..)) => start <= at and (at < end or is-last))
    if is-range and it.len() <= 40 {
      box(part(start, end) + note)
      put(here)
    } else {
      let from = start
      for one in here.sorted(key: ((at, ..)) => at) {
        if one.first() > from { part(from, one.first()) }
        put((one,))
        from = one.first()
      }
      part(from, end) + note
    }
    start = end
  }
}

#let say(s, note: none) = placed(words(s), note: note)

// Marks that are in their word, however far that moves its letters: see late-marks().
#let early = book.at("early_marks", default: ())

// The rest of a word or the one after a space, and the beginning of the next.
#let near = regex("^\\s*\\S*\\s*\\S{0,4}")

// Where a mark stands: the byte before it, and if that may be on the page after the one where its
// word begins, how wide that is, or none. `style` is how the words are set, and `goes-on` whether a
// space comes after them.
//
// It has to be on the page of its word, and no letter should move, or hardly. For a beginning that
// is behind the first letter or the second, since no line ends before these. Where the font has
// something for these pairs, it is behind the space after the word, where it still is on the line
// of the word, or behind a later letter. But if the word is divided over a page, that is one page
// late. A mark before the space would count that space, and one before the word could be on the
// line above.
//
// The end of a passage has its place behind the space too, or before one of the last two letters,
// which are never on a line by themselves.
//
// Only what is near is looked at: the words may be a long paragraph with many marks. `from` is a
// byte some way before the place.
#let still(s, from, at, number, is-end, style, goes-on) = {
  let before = s.slice(from, at).clusters()
  let after = s.slice(at).match(near).text.clusters()
  let is-space(it) = it.trim() == ""
  let divides(it) = it in ("-", "‐", "–", "—", "/", may-break)
  let in-word(it) = not is-space(it) and not divides(it)
  let is-letter(it) = it.contains(regex("[\\p{L}\\p{N}]"))
  // Not at a space of the words themselves.
  if is-end {
    while before.len() > 0 and is-space(before.last()) { after.insert(0, before.pop()) }
  } else {
    while after.len() > 0 and is-space(after.first()) { before.push(after.remove(0)) }
  }
  // How far the letters on its two sides move.
  let moved(before, after) = {
    // A space at the edge of what is measured would not count.
    let (before, after) = ("n" + before.last(), after.first() + "n")
    let set-apart = measure(style([#before#metadata(none)#after])).width
    calc.abs((measure(style(before + after)).width - set-apart).pt())
  }
  let length(before) = from + before.join(default: "").len()

  // The places in the word, up to so many letters: how far each moves what is beside it, its byte,
  // and whether it may be late.
  let places(most) = {
    let found = ()
    let letters = 0
    let (left, right) = (before, after)
    while letters < most {
      let from = if is-end { left } else { right }
      if from.len() == 0 { break }
      let next = if is-end { from.last() } else { from.first() }
      if not in-word(next) { break }
      if is-end { right.insert(0, left.pop()) } else { left.push(right.remove(0)) }
      if is-letter(next) { letters += 1 }
      if letters == 0 or left.len() == 0 or right.len() == 0 { continue }
      if in-word(left.last()) and not is-space(right.first()) {
        found.push((moved(left, right), length(left), letters > 2))
      }
    }
    found.sorted(key: ((far, ..)) => far)
  }
  if not is-end {
    let best = places(2).at(0, default: none)
    if best != none and (best.first() < 0.001 or number in early) { return (best.at(1), none) }
    // A line can end behind a dash that begins it, and what stands there is still on that line.
    if number in early { return (length(before + after.slice(0, 1)), none) }
  }

  // Behind the space after the word, or behind the last of these words.
  let rest = after.position(is-space)
  let word = after.slice(0, rest)
  let next = if rest != none { after.slice(rest).position(it => not is-space(it)) }
  let is-late = not is-end and (word.len() > 3 or word.any(divides))
  let found = ()
  if next != none {
    let (before, after) = (before + after.slice(0, rest + next), after.slice(rest + next))
    found.push((moved(before, after), length(before), is-late))
  } else if rest != none or not goes-on { found.push((0, s.len(), is-late)) }
  let is-good = found.len() > 0 and found.first().first() < 0.001
  // The end of a passage is not put off to that space for less, or if a line can end before it.
  if is-end and (not is-good or word.any(divides)) { (found, is-good) = ((), false) }
  if not is-good {
    found += places(if is-end { 2 } else { after.len() })
  }
  let best = found.sorted(key: ((far, ..)) => far).at(0, default: none)
  if best == none { return (if is-end { length(before) } else { s.len() }, none) }
  let (_, at, is-late) = best
  (at, if is-late { measure(style(word.join())).width })
}

// As say(), with marks for the index: after how many characters each stands, its number, and
// whether it is an end. In a context, given how the words are set, they are where hardly anything
// moves.
#let say-marked(s, marks, note: none, style: none, goes-on: false) = {
  let s = words(s)
  // The byte at which each character begins, and the end. What holds a place is none of them.
  let bytes = ()
  let at = 0
  for one in s.codepoints() {
    if one != may-break { bytes.push(at) }
    at += one.len()
  }
  bytes.push(at)
  placed(s, note: note, marks: marks.map(((after, number, is-end)) => {
    let after = calc.min(after, bytes.len() - 1)
    let at = bytes.at(after)
    let (at, late) = if style == none { (at, none) } else {
      still(s, bytes.at(calc.max(0, after - 40)), at, number, is-end, style, goes-on)
    }
    (at, number, late)
  }))
}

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

// Only what the formatter of citations writes has the first three of these.
#let styled(run, it) = {
  if run.at("sc", default: false) { it = smallcaps(it) }
  if run.at("sup", default: false) { it = super(it) }
  if run.at("sub", default: false) { it = sub(it) }
  if run.b { it = strong(it) }
  if run.i { it = emph(it) }
  it
}

// A note in which something is tagged has a label with the number of its mark, which stands where
// the note is printed.
#let noted(run, runs) = {
  let it = footnote(runs(run.runs))
  if "mark" in run { [#it#label("mark-" + str(run.mark))] } else { it }
}

// In a heading, `aside` keeps its notes out of the bookmark: Typst takes no words for that from
// what it can only make in its place. So the words of a heading are in no context.
#let runs(all, aside: it => it, in-context: false) = {
  let last = " " // the character before, and nothing needs a space at the beginning
  for (index, run) in all.enumerate() {
    let after-text = index > 0 and all.at(index - 1).t == "text"
    if run.t == "text" {
      let next = all.at(index + 1, default: (t: none))
      let note = if next.t == "note" { aside(noted(next, runs)) }
      let marks = run.at("marks", default: ())
      let goes-on = next.t == "needed" or (next.t == "text" and next.s.trim(at: start) != next.s)
      styled(run, if marks.len() == 0 {
        say(run.s, note: note)
      } else {
        say-marked(run.s, marks, note: note, style: if in-context { it => styled(run, it) }, goes-on: goes-on)
      })
      if run.s != "" { last = run.s.clusters().last() }
    } else if run.t == "br" {
      last = " "
      linebreak()
    } else if run.t == "needed" {
      // As in the Word file.
      if last.trim() != "" { " " }
      "[source needed]"
    } else if run.t == "note" and not after-text {
      aside(noted(run, runs))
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
    let own = it.note.at("label", default: none)
    par[#if own != none { mark(int(str(own).trim("mark-"))) }#(str(number) + ". ")#it.note.body]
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

// `gap` is the space around a quote or a list. A list within a list has none of its own. `photo` is
// how a photo is set, which stands in none of these, and `lead` what has to stay with it, and the
// notes in that: see photos.typ.
#let only-lead(_, lead: none) = if lead != none { lead.body }
#let blocks(all, gap, photo: only-lead) = {
  let apart(it) = if gap == none { it } else { block(width: 100%, above: gap, below: gap, it) }
  let set-one(one) = {
    if one.t == "p" {
      let is-marked = one.runs.any(run => "marks" in run)
      par(if is-marked { context runs(one.runs, in-context: true) } else { runs(one.runs) })
    } else if one.t == "h" {
      heading(level: one.level + 1, runs(one.runs, aside: it => context it))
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
  let all = all.filter(one => one.t not in ("p", "h") or has-words(one.runs))
  // At the end there may be only photos with a page each, and what leads to these. No words follow
  // with which a heading there could stay, so it goes with the photo.
  let last = all.len()
  while last > 0 and all.at(last - 1).t in ("photo", "h", "break") {
    let one = all.at(last - 1)
    if one.t == "photo" and one.size != "page" { break }
    last -= 1
  }
  let lead = none
  for (number, one) in all.enumerate() {
    if one.t == "photo" {
      photo(one, lead: lead)
      lead = none
    } else if number >= last and all.slice(number).any(one => one.t == "photo") {
      if lead == none { lead = (body: none, notes: ()) }
      lead.body += set-one(one)
      if one.t == "h" { lead.notes += one.runs.filter(run => run.t == "note") }
    } else {
      set-one(one)
    }
  }
}

// ---------------------------------------------------------------- openings

#let place-of(index) = label("piece-" + str(index))

#let folio = text(font: look.display, ..look.folio, context counter(page).display())

// One line of a title, cut off after a word if it does not fit.
#let shortened(title, style, room) = {
  let fits(it) = measure(style(it)).width <= room * 0.85
  if fits(title) { return style(title) }
  let kept = title.split(" ")
  while kept.len() > 1 and not fits(kept.join(" ") + " …") { let _ = kept.pop() }
  // A single word that does not fit is cut off inside it.
  let kept = kept.join(" ")
  while kept != "" and not fits(kept + " …") { kept = kept.clusters().slice(0, -1).join() }
  style(kept + " …")
}

// The top of the page on which a piece opens. `drop` is the space above it.
#let opening(label-text, title, drop) = {
  v(drop)
  if look.side == left { bar }
  if label-text != none { block(below: 1.82em, (look.label)(label-text)) }
  if title != "" { block(fitted(look.title, title)) }
  if look.after-title != none { block(above: 1.3em, look.after-title) }
}

#let piece-page(piece, index, drop, gap, photo: only-lead) = {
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
  piece.at("marks", default: ()).map(mark).join()
  blocks(piece.blocks, gap, photo: photo)
}
