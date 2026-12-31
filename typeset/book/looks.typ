// The three looks: their fonts, sizes, openings, headings, and small signs.
// The names are those stored with the book; the font files are named in exports/looks.py.
//
// Every look has the same distance from line to line, so that a book is about as long in one
// as in another. The sizes differ, because the letters of one font are larger than another's.

#let draft-pitch = 23.05pt // double-spaced
#let page-pitch = 14.49pt
#let reading-pitch = 15.85pt // with the letters of the draft

#let label-of(piece) = if piece.number != none and piece.kind != "page" {
  (if piece.kind == "part" { "Part " } else { "Chapter " }) + str(piece.number)
}

#let looks = (
  // The sample chapter: one font, everything centered and quiet.
  open: (
    body: ("Literata",),
    display: ("Literata",),
    cap: 0.7, // height of a capital, in ems
    draft: (body: 11.5pt, note: 9.5pt),
    page: (body: 10.5pt, note: 8.5pt),
    features: (:),
    only-upright: none,
    folio: (size: 9pt),
    line-number: (:),
    side: center,
    book-title: it => text(size: 22pt, it),
    label: it => text(size: 9pt, tracking: 0.18em, upper(it)),
    title: it => text(size: 17pt, it),
    after-title: none,
    contents-part: it => text(tracking: 0.05em, smallcaps(it)),
    leader: true,
    section: it => text(weight: "semibold", it),
    section-side: left,
    topic: it => emph(it),
    ornament: text(tracking: 0.6em)[\*#sym.space\*#sym.space\*],
    head: it => text(size: 8.5pt, emph(it)),
    head-side: "outer",
  ),
  // As books looked long ago: old-style figures, small capitals, and a leaf.
  old_style: (
    body: ("EB Garamond",),
    display: ("EB Garamond",),
    cap: 0.65,
    draft: (body: 13pt, note: 10.75pt),
    page: (body: 12pt, note: 9.75pt),
    features: (number-type: "old-style", number-width: "proportional"),
    // Characters that its italics lack and its upright fonts have. They print upright.
    only-upright: regex("[\u{b2}\u{b3}\u{b9}\u{251}-\u{2b6}\u{3d9}-\u{3fb}\u{1d00}-\u{1d2a}\u{2027}\u{2070}-\u{2079}]"),
    folio: (size: 11pt),
    line-number: (size: 9pt, number-type: "lining"),
    side: center,
    book-title: it => text(size: 27pt, it),
    label: it => text(size: 13pt, tracking: 0.12em, smallcaps(all: true, it)),
    title: it => text(size: 21pt, emph(it)),
    after-title: text(size: 15pt)[❦],
    contents-part: it => text(tracking: 0.06em, smallcaps(it)),
    leader: true,
    section: it => text(size: 1.05em, tracking: 0.05em, smallcaps(it)),
    section-side: center,
    topic: it => emph(it),
    ornament: text(size: 1.15em)[❦],
    head: it => text(size: 10pt, tracking: 0.08em, smallcaps(it)),
    head-side: center,
  ),
  // Set to the left, with a font without serifs for all that is not text.
  modern: (
    body: ("Source Serif 4", "Source Sans 3"),
    display: ("Source Sans 3", "Source Serif 4"),
    cap: 0.67,
    draft: (body: 11.75pt, note: 9.5pt),
    page: (body: 10.75pt, note: 8.5pt),
    features: (:),
    only-upright: none,
    folio: (size: 9pt),
    line-number: (:),
    side: left,
    book-title: it => text(size: 27pt, weight: "semibold", it),
    label: it => text(size: 11pt, weight: "semibold", it),
    title: it => text(size: 21pt, weight: "semibold", it),
    after-title: none,
    contents-part: it => text(weight: "semibold", it),
    leader: false,
    section: it => text(size: 1.08em, weight: "semibold", it),
    section-side: left,
    topic: it => emph(it),
    ornament: text(size: 0.8em)[◆],
    head: it => text(size: 8.5pt, it),
    head-side: "outer",
  ),
)

// The bar above an opening in the modern look.
#let bar = block(below: 14pt, line(length: 30pt, stroke: 2.5pt))
