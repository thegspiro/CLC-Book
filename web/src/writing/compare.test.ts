import { expect, test } from "vitest";
import { align, compare, rowsOf, type Comparison } from "./compare";
import { block, heading, line, words } from "./sampleText";

const p = (text: string) => line(words(text));
const doc = (...content: object[]) => block("doc", ...content);
const own = (type: string, id: string, note = "") => ({
  type,
  attrs: { id: id.padEnd(12, "0"), note },
});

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
    return [`${sign}${sign === "~" ? parts : one.line.text}`, ...one.notes].join(" | ");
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
