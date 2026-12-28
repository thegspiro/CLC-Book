// Typesetting trial: two invented chapters in the print-ready and editing-draft layouts.
// build.py passes `layout` ("print" or "draft") and `markers` ("yes" or "no").
#import "index.typ": idx, idx-start, idx-end, idx-see, in-note, print-index

#let layout-name = sys.inputs.at("layout", default: "print")
#assert(layout-name in ("print", "draft"), message: "unknown layout: " + layout-name)
#let draft = layout-name == "draft"
#let draft-date = "Draft of 2026-12-27"
#let book-title = "The Lamp on Quarry Road"

// Words the tests look for. They take no room, so leaving them out moves nothing.
#let mark(name) = if sys.inputs.at("markers", default: "no") == "yes" {
  box(width: 0pt, text(size: 1pt, fill: rgb(0, 0, 0, 0), hyphenate: false, name))
}

// pdfread.py relies on these margins and sizes.
#let bleed = if draft { 0in } else { 0.125in }
#let margin = if draft {
  (left: 1.5in, right: 1.5in, top: 1in, bottom: 1in)
} else {
  (inside: 0.875in, outside: 0.625in, top: 0.8in, bottom: 0.8in)
}
#let body-size = if draft { 11.5pt } else { 10.5pt }
#let note-size = if draft { 9.5pt } else { 8.5pt }
#let caption-size = if draft { 10pt } else { 9pt }

#set document(title: book-title, date: datetime(year: 2026, month: 12, day: 27))
#set text(font: "Literata", fallback: false, size: body-size, lang: "en", region: "us")

// A page is blank when it only exists so that a chapter can open on the right.
#let is-blank(number) = {
  let ends = query(<chapter-end>).map(e => e.location().page())
  let starts = query(heading.where(level: 1)).map(h => h.location().page())
  ends.zip(starts).any(((end, start)) => end < number and number < start)
}

#let running-head() = context {
  let number = here().page()
  set text(size: 8.5pt)
  if draft { return align(right, draft-date) }
  let chapters = query(heading.where(level: 1))
  if number == 1 or is-blank(number) { return }
  if chapters.any(h => h.location().page() == number) { return }
  if query(<bleed-photo>).any(p => p.location().page() == number) { return }
  let before = chapters.filter(h => h.location().page() < number)
  if before.len() == 0 { return }
  if calc.even(number) {
    align(left, emph(book-title))
  } else {
    align(right, emph(before.last().body))
  }
}

#let folio() = context {
  let number = here().page()
  if number == 1 or is-blank(number) { return }
  align(center, text(size: 9pt, str(counter(page).get().first())))
}

#set page(
  width: if draft { 8.5in } else { 6in },
  height: if draft { 11in } else { 9in },
  bleed: bleed,
  margin: margin,
  binding: left,
  header: running-head(),
  header-ascent: 35%,
  footer: folio(),
  footer-descent: 35%,
)
#set par(
  justify: true,
  leading: if draft { 15pt } else { 0.68em },
  spacing: if draft { 15pt } else { 0.68em },
  first-line-indent: 1.4em,
)
#set par.line(numbering: if draft { n => text(size: 8pt, str(n)) }, numbering-scope: "page")

#set footnote.entry(
  separator: line(length: 25%, stroke: 0.5pt),
  clearance: 0.9em,
  gap: 0.55em,
)
#show footnote.entry: it => {
  let number = counter(footnote).at(it.note.location()).first()
  set text(size: note-size)
  set par(leading: 0.55em, spacing: 0.55em, first-line-indent: (amount: 1em, all: true))
  set par.line(numbering: none)
  in-note(number, par[#(str(number) + ". ")#it.note.body])
}

#set heading(numbering: "1")
#show heading.where(level: 1): it => block(width: 100%, below: 2.4em, {
  set par(justify: false, first-line-indent: 0pt, leading: 0.5em)
  set par.line(numbering: none)
  set align(center)
  set text(weight: "regular", hyphenate: false)
  v(if draft { 0.4in } else { 0.55in })
  if it.numbering != none {
    block(below: 1.3em, text(size: 9pt, tracking: 0.18em, upper[Chapter #counter(heading).display("1")]))
  }
  block(text(size: 17pt, it.body))
})
#show heading.where(level: 2): it => block(above: 1.8em, below: 1em, sticky: true, {
  set par.line(numbering: none)
  text(size: body-size, weight: "semibold", it.body)
})

#let new-chapter() = {
  [#metadata(none)<chapter-end>]
  pagebreak(weak: true, to: if not draft { "odd" })
}
#let chapter(title) = {
  new-chapter()
  counter(footnote).update(0)
  heading(level: 1, title)
}

#let figure-number = counter("photo")

#let caption-block(caption) = {
  set text(size: caption-size)
  set par(justify: false, first-line-indent: 0pt, leading: 0.55em)
  set par.line(numbering: none)
  figure-number.step()
  context [Figure #figure-number.get().first(). #caption]
}

// The editing draft shows a labeled box in place of the picture, to save ink.
#let photo-box(description) = block(
  width: 100%, height: 1.6in, stroke: 0.75pt, inset: 12pt, below: 0.7em,
  {
    set align(center + horizon)
    set par(justify: false, first-line-indent: 0pt, leading: 0.55em)
    set par.line(numbering: none)
    context [*PHOTO #(figure-number.get().first() + 1)* \ #description]
  },
)

#let photo(file, width, height, description, caption, marks: none) = block(
  width: 100%, breakable: false, above: 1.6em, below: 1.6em,
  {
    set align(center)
    marks
    if draft {
      photo-box(description)
      caption-block(caption)
    } else {
      block(below: 0.7em, image(file, width: width, height: height))
      block(width: width, caption-block(caption))
    }
  },
)

// A photo that runs off the top and both sides of the printed page.
#let bleed-photo(file, height, description, caption) = if draft {
  photo(file, 100%, height, description, caption)
} else {
  place(top, float: true, clearance: 2em, block(width: 100%, {
    [#metadata(none)<bleed-photo>]
    // The space kept on the page: the picture less what sits in the margin and bleed.
    block(width: 100%, height: height - margin.top - bleed, below: 0.8em, context {
      let side = if calc.odd(here().page()) { margin.inside } else { margin.outside }
      place(top + left, dx: -(side + bleed), dy: -(margin.top + bleed),
        image(file, width: 6in + 2 * bleed, height: height))
    })
    align(center, caption-block(caption))
  }))
}

// ---------------------------------------------------------------- title page

#{
  set align(center)
  set par(justify: false, first-line-indent: 0pt, leading: 0.6em, spacing: 1.2em)
  set par.line(numbering: none)
  v(1.3in)
  text(size: 22pt, book-title)
  parbreak()
  text(size: 11.5pt, emph[A trial history of Cedar Hollow Fellowship])
  v(1fr)
  block(width: 85%, text(size: 9pt)[
    This is a typesetting trial, not a real book. Cedar Hollow Fellowship, the town
    around it, and every person, event, source, and photograph in these pages are
    invented.
  ])
}

// ---------------------------------------------------------------- chapter 1

#chapter[A Room above the Feed Store]

#mark("CHAPTERONE")#idx-see("Pruitt, A.", "Pruitt, Amos")The congregation that now calls itself
Cedar Hollow Fellowship#idx("Cedar Hollow Fellowship", sub: "first meetings") began with
nine adults, four children, and a room that smelled of seed corn. The room was on the
second floor of a feed store#idx("feed store") at the lower end of the town, reached by
an outside stair that iced over every January. Nobody who climbed it in those first
months expected to start a church. They expected, as one of them later put it, to have
somewhere to sing on a weeknight without troubling anyone's furniture.

The store belonged to a widower named Gideon Marsh,#idx("Marsh, Gideon") who charged
nothing for the room and asked only that the lamps be trimmed and the stove left cold.
He did not attend at first. He sat below with his account book while the singing came
down through the floorboards, and on the fourth or fifth week he carried up a crate of
split kindling and stayed.#footnote[Gideon Marsh, account book for the feed store, entry
for the third week of October, Cedar Hollow Fellowship records, box 1. The entry reads
only “kindling, upstairs, no charge.”]

The meetings followed no printed order. Someone proposed a hymn, someone else found the
page, and whoever had the strongest voice that evening gave the pitch. Scripture was
read in turns around the circle, a verse apiece, so that the youngest reader who could
manage it was never left out. Prayer came last and ran long. When it was over the chairs
were stacked against the east wall, because the store needed the floor for sacks on
Saturday mornings.

== The first winter

By December the circle had grown past twenty, and the question of a teacher could no
longer be put off. Several of the men were willing to speak, but none wished to be
thought to have appointed himself. It was Edith Hall#idx("Hall, Edith")#mark("EDITHMARK")
who settled the matter. She taught the lower grades at the town school and was used to
making a timetable out of whatever she was given. She drew up a list of five names, set
a Sunday beside each, and passed it around before anyone had time to object. The list
survives, with two names struck through and one added in a different ink.

The same winter brought the piano.#idx("piano") It had stood for years in the back
parlor of a boarding house, and its owner offered it to anyone who would take it away.
Four men and a borrowed wagon managed the streets well enough, but the outside stair was
another matter. The piano#idx("piano") went up on the hoist that Marsh used for feed,
turning slowly on its ropes above the loading door while half the street came out to
watch. It reached the room with one broken caster and every string intact, though it
stayed a quarter tone flat until spring.

Accounts of that winter agree on the cold and very little else. One remembers thirty
people in the room on Christmas Eve; another says there were never more than the stair
could safely hold, which was not thirty. The minute book was not begun until the
following year, and the earliest pages were written from memory by someone who had
plainly talked the matter over with others first.#footnote[#mark("LONGNOTESTART")The
disagreement about numbers deserves more than a line, because later tellings have leaned
on the larger figure and built a small legend upon it. Three kinds of evidence bear on
the question, and they do not carry equal weight. The first is the recollection of those
who were present. Two such recollections were written down, both long afterward. One,
given at an anniversary supper, speaks of “thirty souls and the stove going,” although
the other recollection, and Marsh's own standing condition, say that the stove was never
lit. A speaker who is wrong about the stove may be right about the crowd, but the detail
should make us careful. The second account, in a letter to a relative who had moved
west, is soberer. It names the families one by one and counts twelve grown people and a
number of children that the writer gives up trying to fix. The letter has the advantage
of being addressed to someone who knew the families and could have caught an error.
The second kind of evidence is physical. The room measured a little under four hundred
square feet by the plan drawn for the fire insurer, and part of that was taken by the
chimney, the stair head, and, after December, the piano. Thirty adults could have stood
in what remained, but they could not have been seated, and no account says that anyone
stood. The third kind of evidence is financial, and it is the least colorful and the
most useful. The first collection for lamp oil was entered in the treasurer's loose
sheets with the givers marked by initials. There are fourteen sets of initials in
December and seventeen in February. Children did not give, and not every adult will
have given every week, so these figures are a floor and not a ceiling. Taken together,
they suggest a regular company of between fifteen and twenty adults by the end of the
first winter, with more on particular evenings. That is the figure this history uses.
It is smaller than the one repeated at later celebrations, but nothing is lost by it.
A gathering that could move a piano up the side of a building, keep a timetable of
teachers, and pay for its own light did not need to be large in order to be serious.
Readers who prefer the older figure should know that it rests on a single speech, made
more than thirty years after the events, by someone who was a child at the time. The
speech is warm and generous, and it is quoted elsewhere in these pages for what it says
about the feeling of those evenings, which no ledger records. On the matter of counting
heads, however, the sheets of the treasurer and the plan of the insurer are better
witnesses than affection, and where they disagree with the speech this account has
followed them without further remark.#mark("LONGNOTEEND")]

What no one disputes is that the company outgrew its arrangements. Coats were piled on
the piano lid. The children sat on the top step with the door open behind them. When the
ice came, two of the older members stopped coming because they could not trust the
stair, and others took to carrying the meeting to them on alternate weeks, four or five
at a time, with whatever hymnbooks they could spare.

== A name and a treasurer

In the spring the company took two steps that made it harder to call itself only a
singing circle. It chose a name, after a discussion that filled most of an evening and
ended with the plainest of the suggestions. It also chose a treasurer, a young clerk
from the freight office called Amos Pruitt, who was thought to be good with figures and
who turned out to be better than that.#footnote[#mark("NOTEMARK")#idx("Pruitt, Amos")Amos
Pruitt kept the accounts for twenty-six years. His sheets for the first two are loose;
from the third they are bound. See Treasurer's sheets, Cedar Hollow Fellowship records,
box 2.]

Pruitt's first act was to ask what the money was for. Lamp oil was agreed, and the
tuning of the piano, and a small sum set by for anyone in the company who fell sick. The
last item was argued over, since a few held that relief was the business of families and
lodges. The majority answered that they had been meeting all winter as something like a
family already, and the fund was voted. Its first payment went in June to a teamster
with a crushed hand, who was not a member and never became one.#footnote[Minute book 1,
p. 4, Cedar Hollow Fellowship records. The teamster is identified only by his first
name.]

By the first anniversary the arrangements of the room had become habits. The lamps were
trimmed by whoever arrived first, and the chairs were set out by whoever arrived second.
A shelf had been put up beside the door for the hymnbooks, which no longer matched one
another, having come from at least three congregations and one school. The list of
teachers now ran to a full quarter in advance. When a newcomer asked who was in charge,
the usual answer was to hand over the list and point to the coming Sunday. It was not an
answer that would serve forever, and several people said as much at the time, but it
carried the company through its second winter and most of its third, and it left behind
a preference for shared work that later arrangements never wholly removed.

// ---------------------------------------------------------------- chapter 2

#chapter[The House on Quarry Road]

#mark("CHAPTERTWO")Four years after the first evening above the feed store, the
congregation owned a half acre on Quarry Road#idx("Quarry Road") and had no idea how to
pay for anything to stand on it. The lot had been part of a stone yard. It was level,
which was in its favor, and it was strewn with broken rock, which was not. Members spent
three Saturdays clearing it by hand and stacked the better pieces along the back line
for a foundation.

#photo("frame.png", 4.5in, 3in,
  [The meeting house with its frame raised],
  [The frame of the meeting house on Quarry Road, seen from the north, with a borrowed
    ladder at the corner post. #box[_Invented photograph._]],
)

The building committee#idx("Cedar Hollow Fellowship", sub: "meeting house") had five
members and at least five opinions. One wanted a steeple and was asked who would climb
it. Another wanted the windows placed high, so that no one would be tempted to look out
during the sermon, and was reminded that the same windows would have to let in air in
August. The plan finally adopted was a plain rectangle with three tall windows on each
side, a stove at the north end, and a platform no higher than a single step, “that the
one speaking be heard and not looked up to.”#footnote[Building committee, report to the
congregation, second page, Cedar Hollow Fellowship records, box 3.]

Money came slowly. Pruitt borrowed nothing without a vote and reported every quarter,
item by item, down to nails. When the funds ran out the work stopped, and it stopped
twice. The walls stood open through one whole autumn. Those who passed on the road
called it the birdcage, and the name stuck long enough to appear, without any apparent
offense, in the congregation's own minutes.

== Looking outward

It was during that unfinished autumn that the congregation first gave money to work it
would never see. The occasion was a visit from a young woman who was preparing to open a
reading room in a lumber camp two days' journey to the north. She spoke from the
platform, which had floorboards but as yet no roof over it, and she asked for books.
#idx-start("missions-early", "missions", sub: "early years")#mark("RANGESTART")The
congregation gave her two crates of them, and then, after a silence that several people
remembered, took up a collection as well. Pruitt recorded it without comment in a new
column, which he headed simply “away.”

The column filled. In the years that followed it paid for the reading room's stove and a
winter's rent, for the passage of a nurse to a river mission far to the south, and for
printing a hymn sheet in the language of the families who had lately come to work the
quarry. None of these sums was large. The minutes record them beside the price of coal
and the repair of the roof, with no change of tone, as though sending money to strangers
were one more part of keeping a house in order.

Not everyone approved. A member who had carried rock for the foundation asked, at an
annual meeting, how a people with no plaster on their own walls could be buying stoves
for other people. The question was a fair one and was treated as such. The answer,
moved by Edith Hall and carried by a narrow margin, was that one dollar in ten would go
into the column headed “away” in good years and bad, and that the walls would be
plastered when the other nine allowed. They were plastered the following spring.

Letters came back. The woman at the lumber camp wrote that the men borrowed the
adventure stories first and the sermons last, but that they returned both. The nurse
wrote once a year, briefly, usually to ask for muslin. Her letters were read aloud from
the platform and then laid in the drawer of the communion table, where they remained
until someone thought to count them and found nineteen.#idx("missions", sub: "early years")
The reading room closed when the camp did, and its books were packed back into the same
two crates and sent on to another.#mark("RANGEEND")#idx-end("missions-early")#footnote[Letters
from the lumber camp and from the river mission, Cedar Hollow Fellowship records, box 4.
The muslin is mentioned in seven of them.]

== The door on Quarry Road

#bleed-photo("feedstore.png", 4.3in,
  [The feed store, with its outside stair and hoist],
  [The feed store where the congregation first met, with the outside stair and the hoist
    that raised the piano. #box[_Invented photograph._]],
)

The house was opened on a Sunday in May, unpainted. Marsh, by then too lame for stairs
of any kind, was carried to a chair beside the stove and given the first hymn to choose.
He chose the one that had been sung on the evening he brought up the kindling. The piano
had been moved across town the day before, this time on level ground, and had lost its
second caster on the way.

The congregation did not sell its chairs or its habits along with the upstairs room.
Scripture was still read around the circle on Wednesday nights, although the circle now
had to be made by dragging benches. The list of teachers continued, copied fresh each
quarter. A visitor in the tenth year remarked that the place had the air of people who
had only just arrived and were not yet sure where to put things. It was meant as a mild
criticism. Those who repeated it did not take it as one.

#photo("portrait.png", 2.25in, 2.8in,
  [Portrait of Edith Hall],
  [Edith Hall, about the time she drew up the first list of teachers.
    #box[_Invented photograph._]],
  marks: idx("Hall, Edith", sub: "photo", italic: true),
)

Edith Hall taught the lower grades for another eighteen years and the Wednesday readers
for longer than that. She declined every office that was offered to her and performed
the duties of several. When she could no longer manage the step to the platform, the
step was taken out, and the platform has been level with the floor ever since. No vote
was recorded. The carpenter's bill, which Pruitt entered under repairs, says only that
the work was done at the request of the whole house.#footnote[Carpenter's bill, filed with the Treasurer's sheets, Cedar Hollow Fellowship
records, box 2. The amount is two dollars and forty cents.]

// ---------------------------------------------------------------- index

#new-chapter()
#heading(level: 1, numbering: none)[Index]
#{
  set text(size: if draft { 10pt } else { 9pt })
  columns(2, gutter: 18pt, print-index())
}
