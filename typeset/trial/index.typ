// The book's index: marks in the text, and the printed index built from them.
// Page numbers are read from where each mark actually landed.

#let idx(name, sub: none, italic: false) = [#metadata(
  (type: "at", name: name, sub: sub, italic: italic),
)<idx>]
#let idx-start(id, name, sub: none) = [#metadata(
  (type: "start", id: id, name: name, sub: sub),
)<idx>]
#let idx-end(id) = [#metadata((type: "end", id: id))<idx>]
#let idx-see(name, target) = [#metadata((type: "see", name: name, target: target))<idx>]

// The number of the footnote being set, so a mark inside it prints as 45n3.
#let _note = state("idx-note", none)
#let in-note(number, body) = {
  _note.update(number)
  body
  _note.update(none)
}

#let _collect() = {
  let entries = (:) // name -> (subheading -> list of locators); "" is no subheading
  let sees = (:)
  let open = (:)
  let add(entries, name, sub, locator) = {
    let key = if sub == none { "" } else { sub }
    let entry = entries.at(name, default: (:))
    entry.insert(key, entry.at(key, default: ()) + (locator,))
    entries.insert(name, entry)
    entries
  }
  for mark in query(<idx>) {
    let data = mark.value
    let page = counter(page).at(mark.location()).first()
    if data.type == "at" {
      let note = _note.at(mark.location())
      entries = add(entries, data.name, data.sub,
        (first: page, last: page, note: note, italic: data.italic))
    } else if data.type == "start" {
      assert(data.id not in open, message: "index range opened twice: " + data.id)
      open.insert(data.id, (name: data.name, sub: data.sub, first: page))
    } else if data.type == "end" {
      assert(data.id in open, message: "index range ended but never started: " + data.id)
      let start = open.remove(data.id)
      entries = add(entries, start.name, start.sub,
        (first: start.first, last: page, note: none, italic: false))
    } else {
      sees.insert(data.name, data.target)
    }
  }
  assert(open.len() == 0, message: "index range never ended: " + open.keys().join(", "))
  for (name, target) in sees {
    assert(target in entries, message: "see entry points at nothing: " + target)
    assert(name not in entries, message: "entry has both pages and see: " + name)
  }
  (entries, sees)
}

// Repeats print once. A page inside a range is covered by the range.
#let _merge(locators) = {
  let ranges = locators.filter(l => l.last > l.first)
  let merged = (:)
  for l in locators {
    let covered = l.first == l.last and l.note == none and not l.italic and ranges.any(
      r => r.first <= l.first and l.first <= r.last)
    if covered { continue }
    let key = str(l.first) + "-" + str(l.last) + "n" + repr(l.note)
    if key in merged {
      // Italic (a photo) only if nothing but photos put the entry on this page.
      merged.at(key).italic = merged.at(key).italic and l.italic
    } else {
      merged.insert(key, l)
    }
  }
  merged.values().sorted(key: l => (l.first, if l.note == none { 0 } else { l.note }))
}

#let _locator(l) = {
  let text-of = str(l.first)
  if l.last > l.first { text-of += "–" + str(l.last) }
  if l.note != none { text-of += "n" + str(l.note) }
  if l.italic { emph(text-of) } else { text-of }
}

#let _locators(list) = for l in _merge(list) { [, ] + _locator(l) }

#let _by-letter(pair) = lower(pair.first())

#let print-index() = context {
  let (entries, sees) = _collect()
  let names = (entries.keys() + sees.keys()).sorted(key: lower)
  set par(justify: false, first-line-indent: 0pt, spacing: 0.55em, leading: 0.55em)
  set par.line(numbering: none)
  set text(hyphenate: false)
  let initial = none
  for name in names {
    let letter = lower(name.first())
    if initial != none and letter != initial { v(0.7em, weak: true) }
    initial = letter
    if name in sees {
      par(hanging-indent: 20pt)[#name, _see_ #sees.at(name)]
    } else {
      let subs = entries.at(name)
      par(hanging-indent: 20pt, name + _locators(subs.at("", default: ())))
      for (sub, locators) in subs.pairs().filter(p => p.first() != "").sorted(key: _by-letter) {
        pad(left: 10pt, par(hanging-indent: 10pt, sub + _locators(locators)))
      }
    }
  }
}
