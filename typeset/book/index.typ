// The index: its entries come sorted, with the numbers of marks. Which page a mark is on is read
// from where it stands in the finished pages.
#import "text.typ": book, say

// By the number of each mark, as a string.
#let pages-of-marks() = {
  let pages = (:)
  for mark in query(<mark>) {
    pages.insert(str(mark.value), counter(page).at(mark.location()).first())
  }
  pages
}

// The marks that can be on the page after the one where their word begins: those behind a word that
// may have begun on the page before, as they stand on the first line and no further in than it is
// wide. `top` is where the second line is, and `left` where the text begins, or a list in it.
#let late-marks(top, left) = query(<late>).filter(it => {
  let at = it.location().position()
  at.y < top and at.x < left + it.value.width
}).map(it => it.value.mark)

// The numbers of the pages, each once, with the first and the last page, the note, and whether only
// photos are what the entry has there. A page in a range is covered by it, but not a note there, and
// not a photo, which would not be seen from the range. Ranges that share a page are one.
#let numbers(places, pages) = {
  // Before the first pages are laid out, no mark is anywhere.
  let page(mark) = pages.at(str(mark), default: 0)
  let (ranges, others, pictured) = ((), (), ())
  for place in places {
    let first = page(place.mark)
    if place.at("photo", default: false) {
      pictured.push(first)
      continue
    }
    let last = if place.end == none { first } else { page(place.end) }
    if last > first { ranges.push((first, last)) } else { others.push((first, place.note)) }
  }
  let joined = ()
  for (first, last) in ranges.sorted() {
    if joined.len() > 0 and first <= joined.last().last() {
      joined.last().last() = calc.max(joined.last().last(), last)
    } else { joined.push((first, last)) }
  }
  let is-covered((at, note)) = {
    note == none and joined.any(((first, last)) => first <= at and at <= last)
  }
  let single = others.filter(it => not is-covered(it)).map(((at, note)) => (at, at, note, false))
  let seen = single.filter(((_, _, note, _)) => note == none).map(((at, ..)) => at)
  let only-seen = pictured.filter(at => at not in seen).map(at => (at, at, none, true))
  (joined.map(((first, last)) => (first, last, none, false)) + single + only-seen)
    .dedup()
    .sorted(key: ((first, _, note, _)) => (first, if note == none { 0 } else { note }))
}

// A line does not end within one of them.
#let number-words((first, last, note, is-photo)) = box({
  let it = str(first)
  if last > first { it += "–" + str(last) }
  if note != none { it += "n" + str(note) }
  if is-photo { emph(it) } else { it }
})

// The words with the numbers of their pages. `inset` is how far in the first line is, and every
// other line is further in than any first line.
#let index-line(it, places, pages, inset, sticky: false) = block(
  width: 100%,
  sticky: sticky,
  par(hanging-indent: 2.4em - inset, it + numbers(places, pages).map(at => ", " + number-words(at)).join()),
  inset: (left: inset),
)

#let index-entries(pages, size: 11pt) = {
  set text(size: size * 0.87, hyphenate: false)
  set par(leading: 0.55em, spacing: 0.55em)
  set block(spacing: 0.55em)
  columns(2, gutter: 0.3in, {
    let letter = none
    for entry in book.index {
      // A space between two letters, but none at the top of a column.
      if letter != none and entry.letter != letter { v(1.4em, weak: true) }
      letter = entry.letter
      let names = entry.points_to.map(say).join("; ")
      let has-more = entry.places.len() + entry.subs.len() > 0
      if has-more {
        // The name is not left alone at the end of a column.
        let goes-on = entry.subs.len() + entry.points_to.len() > 0
        index-line(say(entry.name), entry.places, pages, 0em, sticky: goes-on)
        for sub in entry.subs { index-line(say(sub.words), sub.places, pages, 1.2em) }
        if names != none { index-line([_see also_ #names], (), pages, 1.2em) }
      } else {
        index-line([#say(entry.name), _see_ #names], (), pages, 0em)
      }
    }
  })
}
