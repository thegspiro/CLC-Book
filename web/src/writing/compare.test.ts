import { expect, test } from "vitest";
import { align, compare, rowsOf, type Comparison } from "./compare";
import { byName, wordsOf, type Told } from "./notes/words";
import { block, cited, footnote, heading, line, needed, photo, said, words } from "./sampleText";

const p = (text: string) => line(words(text));
const doc = (...content: object[]) => block("doc", ...content);
const own = (type: string, id: string, note = "") => ({
  type,
  attrs: { id: id.padEnd(12, "0"), note },
});

const plain = (note: Told) => (typeof note === "string" ? note : wordsOf(note));
/** As lines: = the same, + added, - removed, ~ changed, > moved to here, < from here. */
const told = ({ blocks }: Comparison) =>
  blocks.map((one) => {
    const parts = one.parts
      .map((part) => {
        const text = "break" in part ? "¶" : part.runs.map((run) => run.text).join("");
        return part.how === "same" ? text : part.how === "added" ? `[+${text}+]` : `[-${text}-]`;
      })
      .join("");
    const sign = { same: "=", added: "+", removed: "-", changed: "~", moved: ">", left: "<" }[
      one.is
    ];
    return [`${sign}${sign === "~" ? parts : one.line.text}`, ...one.notes.map(plain)].join(" | ");
  });

const caption = (text: string) => ({ caption: [words(text)] });

test("a photo that was added or taken out is named, and its caption is no word that counts", () => {
  const [plain, own] = [photo(1, "one"), photo(2, "two", caption("The old hall"))];
  const found = compare(doc(p("a"), plain), doc(own, p("a")));
  expect(found.blocks.map(({ is, line }) => [is, line.kind, line.photo?.photo_id])).toEqual([
    ["added", "photo", 2],
    ["same", "paragraph", undefined],
    ["removed", "photo", 1],
  ]);
  expect(found.blocks[0]?.line.photo).toEqual(own.attrs);
  expect(found).toMatchObject({ added: 0, removed: 0, changes: 2, isOther: false });
});

test("a photo with another caption or size says which", () => {
  const changed = (old: object, now: object) =>
    compare(doc(p("a"), photo(1, "one", old)), doc(p("a"), photo(1, "one", now))).blocks[1];
  const notes = (old: object, now: object) => changed(old, now)?.notes;
  expect(changed({}, {})).toMatchObject({ is: "same", notes: [] });
  expect(changed({}, { size: "page" })?.is).toBe("changed");
  expect(notes({}, { size: "page" })).toEqual([
    "It was as wide as the text, and is on a page of its own now.",
  ]);
  expect(notes(caption("The hall"), { ...caption("The old hall"), size: "half" })).toEqual([
    "It was as wide as the text, and is half as wide as the text now.",
    "The caption was “The hall”, and is “The old hall” now.",
  ]);
  expect(notes({}, caption("The hall"))).toEqual([
    "The caption was that of the library, and is “The hall” now.",
  ]);
  expect(notes(caption("The hall"), {})).toEqual([
    "The caption was “The hall”, and is that of the library now.",
  ]);
  expect(notes(caption("The hall"), { caption: [] })).toEqual([
    "The caption was “The hall”, and is gone now.",
  ]);
  expect(notes({ caption: [] }, {})).toEqual([
    "The caption is that of the library now. There was none.",
  ]);
  expect(notes(caption("The hall"), { caption: [words("The hall", "italic")] })).toEqual([
    "The formatting of the caption changed.",
  ]);
});

test("a photo that stands elsewhere now was moved, also when its place has another id", () => {
  const rest = [p("One paragraph."), p("Another of them.")];
  const found = compare(
    doc(photo(1, "one"), ...rest),
    doc(...rest, photo(1, "two", { size: "half" })),
  );
  expect(told(found)).toEqual([
    "< | It is further down now.",
    "=One paragraph.",
    "=Another of them.",
    "> | It was further up. | It was as wide as the text, and is half as wide as the text now.",
  ]);
  expect(found).toMatchObject({ added: 0, removed: 0 });
});

test("a photo goes along with its section, and one that was exchanged is two changes in one", () => {
  const [one, two] = [
    [heading(1, "One", "one"), photo(1, "a")],
    [heading(1, "The second one", "two"), photo(2, "b"), p("Eleven people came that day.")],
  ];
  const found = compare(doc(...one, ...two), doc(...two, ...one));
  expect(found.blocks.filter(({ line }) => line.photo).every(({ is }) => is === "same")).toBe(true);
  const other = compare(doc(photo(1, "a"), p("x")), doc(photo(2, "a"), p("x")));
  expect(other.blocks.map(({ is }) => is)).toEqual(["removed", "added", "same"]);
  expect(other.changes).toBe(1);
});

test("two texts that are the same", () => {
  const text = doc(heading(1, "One", "one"), p("They met."));
  const found = compare(text, structuredClone(text));
  expect(told(found)).toEqual(["=One", "=They met."]);
  expect(found).toMatchObject({ added: 0, removed: 0, changes: 0 });
});

test("words that were added and removed in a paragraph", () => {
  const found = compare(
    doc(p("a"), p("They met on a wet Sunday in the hall.")),
    doc(p("a"), p("They met on a dry Sunday in the old hall.")),
  );
  expect(told(found)).toEqual(["=a", "~They met on a [-wet -][+dry +]Sunday in the [+old +]hall."]);
  expect(found).toMatchObject({ added: 2, removed: 1, changes: 1 });
});

test("a sentence that was written anew is not mixed word by word", () => {
  const found = compare(
    doc(p("They met on a wet Sunday in the hall. He was the first to come to it.")),
    doc(p("They met on a wet Sunday in the hall. Later she sold the piano to a friend.")),
  );
  expect(told(found)).toEqual([
    "~They met on a wet Sunday in the hall. [-He was the first to come to it-][+Later she sold the piano to a friend+].",
  ]);
});

test("paragraphs that are new, or gone, and one that has nothing in common", () => {
  expect(
    told(compare(doc(p("One."), p("Two."), p("Three.")), doc(p("One."), p("Three."), p("Four.")))),
  ).toEqual(["=One.", "-Two.", "=Three.", "+Four."]);
  expect(
    told(compare(doc(p("The roof leaked all winter.")), doc(p("Nobody knew her name.")))),
  ).toEqual(["-The roof leaked all winter.", "+Nobody knew her name."]);
});

test("a paragraph that was divided, or joined to the next", () => {
  const whole = "They met on a wet Sunday. The piano was out of tune, and nobody minded.";
  const [first, second] = [whole.slice(0, 26), whole.slice(26)];
  const [one, two] = [doc(p("a"), p(whole)), doc(p("a"), p(first.trim()), p(second))];
  expect(told(compare(one, two))).toEqual([
    "=a",
    "~They met on a wet Sunday.[+¶+]The piano was out of tune, and nobody minded.",
  ]);
  expect(compare(one, two)).toMatchObject({ added: 0, removed: 0, changes: 1 });
  expect(told(compare(two, one))[1]).toContain("Sunday. [-¶-]The piano");
});

const sections = {
  first: [
    heading(1, "The gathering", "gathering"),
    p("Eleven people came that day, and stayed."),
    p("It rained."),
  ],
  piano: [heading(1, "The piano", "piano"), p("Someone had borrowed it."), p("It was old.")],
  home: [heading(1, "A home", "home"), p("In spring they moved."), p("They looked at four.")],
};

test("a section that was moved is told as moved, with nothing added or removed", () => {
  const { first, piano, home } = sections;
  const found = compare(doc(...first, ...piano, ...home), doc(...piano, ...first, ...home));
  expect(found).toMatchObject({ added: 0, removed: 0, changes: 1 });
  const all = told(found);
  expect(all).toHaveLength(9);
  expect(all.filter((one) => !one.startsWith("="))).toEqual([
    "~The piano | This section was moved here. It was after “The gathering”.",
  ]);
});

test("a moved section that was changed too shows what changed in it", () => {
  const { first, piano, home } = sections;
  const [title, , old] = piano as [object, object, object];
  const now = [title, p("Someone had borrowed it for a day."), old];
  const found = told(compare(doc(...first, ...piano, ...home), doc(...now, ...first, ...home)));
  expect(found.filter((one) => !one.startsWith("="))).toEqual([
    "~The piano | This section was moved here. It was after “The gathering”.",
    "~Someone had borrowed it [+for a day+].",
  ]);
});

test("a section that was moved with its topics is one move, and one to the front says so", () => {
  const topic = [heading(2, "The first winter", "winter"), p("Cold it was, and long.")];
  const { first, piano, home } = sections;
  const before = doc(...home, ...piano, ...first, ...topic, p("Then came the thaw, at last."));
  const now = doc(...home, ...first, ...topic, p("Then came the thaw, at last."), ...piano);
  const [only, ...more] = compare(before, now).blocks.filter(({ is }) => is !== "same");
  expect(more).toEqual([]);
  // The smaller of the two is what moved.
  expect(only?.notes).toEqual(["This section was moved here. It was after “A home”."]);
  const front = compare(doc(...piano, ...first, ...home), doc(...first, ...home, ...piano));
  expect(front.blocks.flatMap(({ notes }) => notes)).toEqual([
    "This section was moved here. It was at the beginning.",
  ]);
});

test("a section heading that is gone leaves its paragraphs as they are", () => {
  const { first, piano } = sections;
  const now = doc(...first, ...piano.slice(1));
  expect(told(compare(doc(...first, ...piano), now)).filter((one) => !one.startsWith("="))).toEqual(
    ["-The piano"],
  );
});

test("a paragraph that was moved is not read twice", () => {
  const far = "Someone had borrowed a piano for it.";
  const found = compare(
    doc(p(far), p("One here."), p("Two here."), p("Three here.")),
    doc(p("One here."), p("Two here."), p("Three here."), p(far)),
  );
  expect(told(found)).toEqual([
    `<${far} | It is further down now.`,
    ...["=One here.", "=Two here.", "=Three here."],
    `>${far} | It was further up.`,
  ]);
  expect(found).toMatchObject({ added: 0, removed: 0, changes: 2 });
});

test("a change only in formatting, kind, status, or note is told in words", () => {
  const before = doc(
    heading(1, "The piano", "piano", { status: "drafting", note: "Ask Ruth" }),
    p("She read A Hall of Our Own twice."),
    p("Eleven people"),
    p("Two  spaces"),
  );
  const now = doc(
    heading(1, "The piano", "piano", { status: "done", note: "Ask Ruth, and her brother" }),
    line(words("She read "), words("A Hall of Our Own", "italic"), words(" twice.")),
    block("bulletList", block("listItem", p("Eleven people"))),
    p("Two spaces"),
  );
  const found = compare(before, now);
  expect(told(found)).toEqual([
    "~The piano | The status was Drafting, and is Done now. | The planning note was “Ask Ruth”, and is “Ask Ruth, and her brother” now.",
    "~She read A Hall of Our Own twice. | Now in italics: “A Hall of Our Own”.",
    "~Eleven people | This was a paragraph, and is a paragraph in a list now.",
    "~Two spaces | Only spaces or line breaks changed.",
  ]);
  expect(found).toMatchObject({ added: 0, removed: 0 });
  expect(told(compare(now, before))[1]).toBe(
    "~She read A Hall of Our Own twice. | No longer in italics: “A Hall of Our Own”.",
  );
});

test("private marks and their notes are told in words, also those of what is gone", () => {
  const marked = (...marks: object[]) => line({ type: "text", text: "It was old.", marks });
  const before = doc(
    marked(own("reEdit", "a", "Say how old")),
    p("In spring they moved."),
    line({ type: "text", text: "Nobody minded.", marks: [own("like", "b")] }),
  );
  const now = doc(
    marked(own("reEdit", "a", "Say how old, and why")),
    line(words("In spring they moved."), { type: "stop", attrs: own("", "c", "More here").attrs }),
  );
  expect(told(compare(before, now))).toEqual([
    "~It was old. | The note of the mark Re-edit was “Say how old”, and is “Say how old, and why” now.",
    "~In spring they moved. | The mark Come back was added, with the note “More here”.",
    "-Nobody minded. | It had the mark I like this.",
  ]);
  expect(told(compare(now, before)).slice(1)).toEqual([
    "~In spring they moved. | The mark Come back was taken away. Its note was “More here”.",
    "+Nobody minded. | It has the mark I like this.",
  ]);
});

const marked = (text: string, ...marks: object[]) => ({ type: "text", text, marks });
const edit = own("reEdit", "a");
test("what a private mark covers, its kind, and its place are compared", () => {
  const notes = (before: object[], now: object[]) => {
    const found = compare(doc(...before), doc(...now));
    expect(found.changes).toBeGreaterThan(0);
    return found.blocks.flatMap((one) => one.notes);
  };
  const wide = [line(marked("One two three four", edit))];
  const narrow = [line(marked("One", edit), words(" two three four"))];
  expect(notes(narrow, wide)).toEqual([
    "The mark Re-edit is on “One two three four” now. It was on “One”.",
  ]);
  expect(notes(wide, narrow)).toEqual([
    "The mark Re-edit is on “One” now. It was on “One two three four”.",
  ]);
  // In another paragraph, and in one paragraph more or less.
  const [first, second] = [p("They met there."), p("It was old.")];
  const [one, two] = [line(marked("They met there.", edit)), line(marked("It was old.", edit))];
  expect(notes([one, second], [first, two])).toEqual([
    "The mark Re-edit is on “It was old.” now. It was on “They met there.”.",
  ]);
  expect(notes([one, two], [one, second])).toEqual([
    "The mark Re-edit is on “They met there.” now. It was on “They met there. It was old.”.",
  ]);
  // The same words in another place.
  expect(
    notes(
      [line(marked("so", edit), words(" and so"))],
      [line(words("so and "), marked("so", edit))],
    ),
  ).toEqual(["The mark Re-edit is in another place now."]);
  const stop = { type: "stop", attrs: own("", "c").attrs };
  expect(notes([line(words("One "), stop, words("two"))], [line(words("One two"), stop)])).toEqual([
    "The mark Come back is in another place now.",
  ]);
  expect(notes([one], [line(marked("They met there.", own("like", "a")))])).toEqual([
    "The mark Re-edit is I like this now.",
  ]);
});

test("a mark around words that were rewritten is only told of when it covers others", () => {
  const before = doc(line(words("They met on "), marked("a wet Sunday", edit), words(" there.")));
  const same = doc(line(words("They met on "), marked("a dry Sunday", edit), words(" there.")));
  expect(compare(before, same).blocks[0]?.notes).toEqual([]);
  const wider = doc(line(words("They "), marked("met on a dry Sunday", edit), words(" there.")));
  expect(compare(before, wider).blocks[0]?.notes).toEqual([
    "The mark Re-edit is on “met on a dry Sunday” now. It was on “a wet Sunday”.",
  ]);
});

const from = (id: string, text: string) => footnote(id, said(words(text)));
test("footnotes that are new, gone, changed, or in another place are told with their words", () => {
  const say = byName((id: number) => (id === 1 ? "Ellison, The Hall" : null));
  const before = doc(
    line(words("They met on Sundays."), from("a", "So she said."), words(" It rained.")),
    line(words("The piano was old."), footnote("b", cited(1, "12")), words(" Nobody minded.")),
    line(words("In spring they moved."), from("c", "Not all of them.")),
  );
  const now = doc(
    line(words("They met on Sundays."), words(" It rained."), from("a", "So she said.")),
    line(
      words("The piano"),
      from("d", "A gift."),
      words(" was old."),
      footnote("b", cited(2, "12")),
    ),
    line(words("In spring they moved.")),
  );
  const last = now as { content: { content: object[] }[] };
  last.content[1]?.content.push(words(" Nobody minded."));
  const found = compare(before, now, null, say);
  expect(told(found)).toEqual([
    "~They met on Sundays. It rained. | Footnote 1 is in another place now.",
    "~The piano was old. Nobody minded. | + Footnote 2 was added after “The piano”: “A gift.” | Footnote 3 was “Ellison, The Hall, p. 12”, and is “a source, p. 12” now.",
    "~In spring they moved. | − Footnote 3 was taken out after “In spring they moved.”. It was “Not all of them.”",
  ]);
  expect(found).toMatchObject({ added: 0, removed: 0, changes: 1, isOther: false });
  // The numbers stand where they are in the text.
  const signs = found.blocks.map(({ line }) =>
    line.runs.map(({ text, signs = [] }) => text + signs.map((one) => `^${one}`).join("")).join(""),
  );
  expect(signs).toEqual([
    "They met on Sundays. It rained.^1",
    "The piano^2 was old.^3 Nobody minded.",
    "In spring they moved.",
  ]);
});

test("two notes side by side that changed places are told, and those that did not are not", () => {
  const [a, b, c] = [from("a", "Ask Ruth."), from("b", "Nor Ann."), from("c", "In May.")];
  const at = (...notes: object[]) =>
    doc(line(words("They met."), ...notes, words(" It rained."), from("z", "Hard.")));
  const notes = (one: object, other: object) =>
    compare(one, other).blocks.flatMap((block) => block.notes.map(plain));
  expect(notes(at(a, b), at(b, a))).toEqual([
    "Footnote 1 is in another place now.",
    "Footnote 2 is in another place now.",
  ]);
  expect(notes(at(a, needed("n")), at(needed("n"), a))).toEqual([
    "The mark Source needed is in another place now.",
    "Footnote 1 is in another place now.",
  ]);
  // Another one before, between, or no longer there moves none.
  expect(notes(at(a, b), at(c, a, b))).toEqual([
    "+ Footnote 1 was added after “They met.”: “In May.”",
  ]);
  expect(notes(at(a, b), at(a, c, b))).toHaveLength(1);
  expect(notes(at(c, a, b), at(a, b))).toHaveLength(1);
});

test("in a line that is new or gone, or was written anew, and with an id of its own after a paste", () => {
  const before = doc(p("One."), line(words("The roof leaked all winter."), from("a", "Ask Ruth.")));
  const now = doc(p("One."), line(words("Nobody knew her name."), from("b", "Nor his.")));
  expect(told(compare(before, now))).toEqual([
    ...["=One.", "-The roof leaked all winter. | − Footnote 1 was taken out. It was “Ask Ruth.”"],
    "+Nobody knew her name. | + Footnote 1 was added: “Nor his.”",
  ]);
  const pasted = doc(p("One."), line(words("The roof leaked all winter."), from("c", "Ask Ruth.")));
  expect(told(compare(before, pasted))).toEqual(["=One.", "=The roof leaked all winter."]);
  const wider = doc(
    p("One."),
    line(words("The old roof leaked nearly all winter."), from("a", "Ask Ruth."), words(" So.")),
  );
  const [, block] = compare(before, wider).blocks;
  expect(block?.notes).toEqual([]);
  const signs = block?.parts.flatMap((one) =>
    "runs" in one ? one.runs.flatMap(({ signs = [] }) => signs) : [],
  );
  expect(signs).toEqual(["1"]);
});

test("a source that is needed, its note, and what became of it", () => {
  const at = (...more: object[]) => doc(line(words("One two."), ...more));
  const notes = (one: object, other: object) => compare(one, other).blocks[0]?.notes ?? [];
  const [none, bare, noted] = [at(), at(needed("a")), at(needed("a", "Ask Ruth"))];
  expect(notes(none, noted)).toEqual([
    "+ The mark Source needed was added after “One two.”, with the note “Ask Ruth”.",
  ]);
  expect(notes(noted, none)).toEqual([
    "− The mark Source needed was taken away after “One two.”. Its note was “Ask Ruth”.",
  ]);
  expect(notes(bare, noted)).toEqual([
    "The note of the mark Source needed is “Ask Ruth” now. There was none.",
  ]);
  expect(notes(noted, at(from("a", "She said.")))).toEqual([
    "Footnote 1 is there now, where a source was needed: “She said.”",
    "The note of what was needed was “Ask Ruth”.",
  ]);
  const unsure = from("a", "She said.");
  const both = [at({ ...unsure, attrs: { ...unsure.attrs, unsure: true } }), at(unsure)] as const;
  expect(notes(...both)).toEqual(["Footnote 1 is checked now."]);
  const bold = { type: "text", text: "She said.", marks: [{ type: "bold" }] };
  const [looks = ""] = notes(at(unsure), at(footnote("a", said(bold))));
  expect(plain(looks)).toBe("Footnote 1 is not the same as before: “She said.”");
  // It looks here as it does in the footnote.
  expect(looks).toContainEqual({ text: "She said.", bold: true, italic: false });
});

test("a footnote in words that look otherwise is not taken for another look", () => {
  const before = doc(line(words("They "), words("sang", "italic"), words(" on Sundays.")));
  const now = doc(
    line(words("They "), words("sang", "italic"), words(" on"), from("a", "b"), words(" Sundays.")),
  );
  expect(told(compare(before, now))).toEqual([
    "~They sang on Sundays. | + Footnote 1 was added after “They sang on”: “b”",
  ]);
});

test("where items, lists, and quotes begin is compared", () => {
  const item = (...all: string[]) => block("listItem", ...all.map(p));
  const list = (...all: object[]) => block("bulletList", ...all);
  const quote = (...all: string[]) => block("blockquote", ...all.map(p));
  const both = (one: object[], other: object[]) => [
    told(compare(doc(...one), doc(...other))),
    told(compare(doc(...other), doc(...one))),
  ];
  expect(both([list(item("One."), item("Two."))], [list(item("One.", "Two."))])).toEqual([
    ["=One.", "~Two. | It is in the same item as the one before it now."],
    ["=One.", "~Two. | It is in an item of its own now."],
  ]);
  expect(both([quote("One.", "Two.")], [quote("One."), quote("Two.")])).toEqual([
    ["=One.", "~Two. | A new quote begins here now."],
    ["=One.", "~Two. | It is in the same quote as the one before it now."],
  ]);
  expect(
    both([list(item("One."), item("Two."))], [list(item("One.")), list(item("Two."))]),
  ).toEqual([
    ["=One.", "~Two. | A new list begins here now."],
    ["=One.", "~Two. | It is in the same list as the one before it now."],
  ]);
  // One more item at the front gives the others other numbers, and that says nothing.
  const numbers = (...all: string[]) => block("orderedList", ...all.map((one) => item(one)));
  expect(told(compare(doc(numbers("One.", "Two.")), doc(numbers("New.", "One.", "Two."))))).toEqual(
    ["+New.", "=One.", "=Two."],
  );
});

test("a scene break is not the same as an empty line", () => {
  const empty = doc(p("One."), line({ type: "hardBreak" }), p("Two."));
  const found = compare(doc(p("One."), { type: "sceneBreak" }, p("Two.")), empty);
  expect(found.blocks.map(({ is }) => is)).toEqual(["same", "removed", "added", "same"]);
  expect(found.isOther).toBe(false);
});

test("what no rule here tells of is still not taken as the same", () => {
  const one = doc(heading(1, "The piano", "piano"), p("Old."));
  expect(compare(one, structuredClone(one)).isOther).toBe(false);
  // As a heading that was typed anew.
  const other = doc(heading(1, "The piano", "again"), p("Old."));
  expect(compare(one, other)).toMatchObject({ changes: 0, isOther: true });
  // The order in which something is stored says nothing.
  const { type, attrs, content } = heading(1, "The piano", "piano");
  expect(compare(one, doc({ content, attrs, type }, p("Old."))).isOther).toBe(false);
});

test("a title that was changed is the same section, and its planning note is not lost", () => {
  const before = doc(heading(1, "The piano", "piano", { note: "Ask Ruth" }), p("Old."));
  expect(told(compare(before, doc(heading(1, "A borrowed piano", "piano"), p("Old."))))).toEqual([
    "~[-The -][+A borrowed +]piano | The planning note was “Ask Ruth”, and is gone now.",
    "=Old.",
  ]);
  expect(told(compare(before, doc(p("Old."))))).toEqual([
    "-The piano | Its planning note was “Ask Ruth”.",
    "=Old.",
  ]);
});

test("a section that went into a chapter is not compared with the rest of that chapter", () => {
  const part = doc(p("The piano stayed."), p("It was old."));
  const now = doc(
    p("Before."),
    heading(1, "x", "x"),
    p("The piano stayed."),
    p("It was new."),
    p("After."),
  );
  const found = compare(part, now, "old");
  expect(told(found)).toEqual([
    ...["=Before.", "=x", "=The piano stayed.", "~It was [-old-][+new+]."],
    "=After.",
  ]);
  expect(found.blocks.map(({ isAround }) => isAround === true)).toEqual([
    true,
    true,
    false,
    false,
    true,
  ]);
  expect(found).toMatchObject({ added: 1, removed: 1, changes: 1 });
});

test("what did not change folds, with a paragraph on each side, and says how far it goes", () => {
  const many = Array.from({ length: 9 }, (_, n) => p(`Paragraph ${n} is here.`));
  const before = doc(
    p("First day here."),
    ...many,
    heading(1, "Home", "home"),
    p("In spring."),
    p("Last one."),
  );
  const now = doc(
    p("The first day here."),
    ...many,
    heading(1, "Home", "home"),
    p("In spring."),
    p("The last one."),
  );
  const rows = rowsOf(compare(before, now));
  expect(rows.map(({ is, blocks }) => [is, blocks.length])).toEqual([
    ...[
      ["change", 1],
      ["same", 1],
      ["fold", 9],
      ["same", 1],
      ["change", 1],
    ],
  ]);
  expect(rows[2]).toMatchObject({ paragraphs: 8, to: "Home" });
});

test("scripts without spaces, and every character, stay whole", () => {
  expect(told(compare(doc(p("在一个下雨的星期天")), doc(p("在一个晴朗的星期天"))))).toEqual([
    "~在一个[-下雨-][+晴朗+]的星期天",
  ]);
  const odd = "בְּרֵאשִׁית 🎹 e\u0301 don’t 1977–1980 …";
  const [found] = compare(doc(p(odd)), doc(p(`${odd} x`))).blocks;
  expect(told({ blocks: [found], added: 0, removed: 0, changes: 0 } as Comparison)).toEqual([
    `~${odd} [+x+]`,
  ]);
});

test("nothing is lost: both texts can be read out of any comparison", () => {
  const pool = "a b c d e f, g. h i j".split(" ");
  let seed = 7;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const sentence = () =>
    Array.from({ length: 1 + next(9) }, () => pool[next(pool.length)]).join(" ");
  const ids = ["one", "two", "three", "four"];
  const make = () => {
    const left = [...ids];
    return Array.from({ length: next(12) + 1 }, () =>
      next(4) === 0 && left.length > 0
        ? heading(next(2) === 0 ? 1 : 2, sentence(), left.splice(next(left.length), 1)[0] ?? "")
        : p(sentence()),
    );
  };
  const textOf = (one: object) => (one as { content: { text: string }[] }).content[0]?.text ?? "";
  for (let round = 0; round < 2_000; round++) {
    const before = make();
    const now =
      next(2) === 0 ? make() : before.toSpliced(next(before.length), next(3), p(sentence()));
    const { blocks } = compare(doc(...before), doc(...now));
    const side = (which: "added" | "removed") =>
      blocks
        .filter(({ is }) => is !== (which === "added" ? "removed" : "added"))
        .filter(({ is }) => is !== (which === "added" ? "left" : "moved"))
        .flatMap(({ is, parts, line }) =>
          is !== "changed"
            ? [line.text]
            : parts
                .filter(({ how }) => how === "same" || how === which)
                .map((part) => ("break" in part ? "\n" : part.runs.map((run) => run.text).join("")))
                .join("")
                .split("\n"),
        );
    const bare = (all: string[]) => all.map((one) => one.replace(/\s/g, ""));
    // The later text in its order, and of the earlier one every paragraph, wherever it stands.
    expect(bare(side("added"))).toEqual(bare(now.map(textOf)));
    expect(bare(side("removed")).sort()).toEqual(bare(before.map(textOf)).sort());
  }
});

test("align finds what two rows have in common, in order", () => {
  expect(align([1, 2, 3, 4], [2, 9, 4])).toEqual([
    [1, 0],
    [3, 2],
  ]);
});

test("a way through two rows that takes more than a million steps is not gone to its end", () => {
  const between = (mark: number, size: number) => [mark, ...new Array<number>(size).fill(1), mark];
  expect(align(between(2, 900_000), between(3, 900_000)).length).toBe(900_000);
  // Nothing in it comes only once, so all of it is told as written anew.
  expect(align(between(2, 1_100_000), between(3, 1_100_000)).length).toBe(0);
});

const vocabulary = Array.from({ length: 3_000 }, (_, n) => `w${(n * 7919).toString(36)}`);
function long(seed: number, paragraphs = 250, each = 80) {
  let at = seed;
  const next = () => (at = (at * 48271) % 2147483647);
  const pick = () => vocabulary[Math.floor((next() / 2147483647) ** 3 * vocabulary.length)] ?? "";
  return Array.from({ length: paragraphs }, () => Array.from({ length: each }, pick).join(" "));
}
test.each([
  ["a few changes", (all: string[]) => all.map((one, n) => (n % 9 === 0 ? `${one} more` : one))],
  ["a word in every sentence", (all: string[]) => all.map((one) => one.replaceAll(" w1", " x w1"))],
  ["written anew", () => long(99)],
  ["the other way round", (all: string[]) => all.toReversed()],
  ["all in one paragraph", (all: string[]) => [all.join(" ")]],
])("20,000 words are compared in far less than a second: %s", (_, change) => {
  const before = long(5);
  const [one, two] = [doc(...before.map(p)), doc(...change(before).map(p))];
  const start = performance.now();
  compare(one, two);
  expect(performance.now() - start).toBeLessThan(500);
});

test("the longest texts end too: one word of megabytes, and one paragraph with every word new", () => {
  const huge = (letter: string) => doc(p("start"), p(letter.repeat(3_000_000)), p("end"));
  const start = performance.now();
  expect(compare(huge("a"), huge("b"))).toMatchObject({ added: 1, removed: 1 });
  compare(doc(p(long(1).join(" "))), doc(p(long(2).join(" "))));
  compare(doc(...long(1, 20_000, 5).map(p)), doc(...long(2, 20_000, 5).map(p)));
  expect(performance.now() - start).toBeLessThan(4_000);
});
