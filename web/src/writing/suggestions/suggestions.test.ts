/** Suggested changes: which are live, what is different in each, and deciding on them. */

import { readFileSync } from "node:fs";
import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { DecorationSet } from "@tiptap/pm/view";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { toClipboard } from "../../testing";
import { compare } from "../compare";
import { asHtml, plainWords } from "../copyWords";
import { makeEditor } from "../makeEditor";
import { marksOf } from "../marking";
import { changeNote, insertFootnote } from "../notes/commands";
import { allNotes } from "../notes/numbers";
import type { FootnoteAttrs } from "../notes/shape";
import { cleanHtml } from "../paste";
import { schema } from "../schema";
import { block, footnote, heading, line, needed, photo, said, words } from "../sampleText";
import { tagsOf } from "../tags/reading";
import { takeFor } from "../taken";
import type { Doc } from "../types";
import { accept, acceptAll, reject, rejectAll, takesNote } from "./decide";
import { choose, currentIn } from "./look";
import { suggestionsIn } from "./suggestion";

type Mark = { type: string; attrs?: object };
const p = (...content: (string | object)[]) =>
  line(...content.map((one) => (typeof one === "string" ? words(one) : one)));
const mark = (id: string, was: string, now: string | object[] = "", by = "Editor"): Mark => ({
  type: "suggestion",
  attrs: {
    ...{ id: id.padEnd(12, "0"), by, was },
    words: typeof now !== "string" ? now : now === "" ? [] : [words(now)],
  },
});
const on = (text: string, ...marks: Mark[]) => ({ type: "text", text, marks });
/** Words with one suggestion on all of them. */
const for_ = (was: string, now: string | object[] = "", id = "one", ...more: Mark[]) =>
  on(was, ...more, mark(id, was, now));
const bold: Mark = { type: "bold" };
const italic: Mark = { type: "italic" };
const like = (id: string, note = ""): Mark => ({
  ...{ type: "like", attrs: { id: id.padEnd(12, "0"), note } },
});
const tag = (id: string): Mark => ({
  type: "tag",
  attrs: { id: id.padEnd(12, "0"), subject_id: 7, sub: "", listed: true },
});
const stop = (...marks: Mark[]) => ({
  ...{ type: "stop", attrs: { id: "stop00000000", note: "" } },
  ...(marks.length > 0 ? { marks } : {}),
});
const marked = (node: object, ...marks: Mark[]) => ({ ...node, marks });

let editor: Editor;
const start = (...content: object[]) => {
  editor = makeEditor({
    element: document.body.appendChild(document.createElement("div")),
    text: block("doc", ...content),
  });
};
beforeEach(() => {
  takeFor("nobody");
  takeFor("someone");
});
afterEach(() => {
  editor.destroy();
  localStorage.clear();
});

const doc = () => editor.state.doc;
/** Each paragraph, with signs for notes and stops, bold as <b>, italics as <i>. */
const reads = () => {
  const lines: string[] = [];
  doc().descendants((node) => {
    if (!node.isTextblock) return true;
    lines.push(
      node.children
        .map((one) => {
          const signs: Record<string, string> = { footnote: "^", stop: "!", hardBreak: "/" };
          const has = (name: string) => one.marks.some(({ type }) => type.name === name);
          const text = one.text ?? signs[one.type.name] ?? "?";
          const slanted = has("italic") ? `<i>${text}</i>` : text;
          return has("bold") ? `<b>${slanted}</b>` : slanted;
        })
        .join(""),
    );
    return false;
  });
  return lines;
};
const partsNow = (index = 0) => (allNotes(doc())[index]?.node.attrs as FootnoteAttrs).parts;
/** What goes and what comes for each. */
const seen = () =>
  suggestionsIn(doc()).map(({ gone, words }) =>
    [gone, words].map((runs) =>
      runs
        .map(({ text, bold, italic }) => {
          const slanted = italic === true ? `<i>${text}</i>` : text;
          return bold === true ? `<b>${slanted}</b>` : slanted;
        })
        .join(""),
    ),
  );
const ids = () => suggestionsIn(doc()).map(({ id }) => id.replace(/0+$/, ""));
const the = (id: string) => id.padEnd(12, "0");
const hasMark = () => JSON.stringify(doc().toJSON()).includes('"suggestion"');
function at(text: string, after = false): number {
  let found = -1;
  doc().descendants((node, pos) => {
    const index = (node.text ?? "").indexOf(text);
    if (index !== -1 && found === -1) found = pos + index + (after ? text.length : 0);
  });
  expect(found, text).not.toBe(-1);
  return found;
}
const select = (from: number, to = from) => {
  const { tr } = editor.state;
  editor.view.dispatch(closeHistory(tr.setSelection(TextSelection.create(doc(), from, to))));
};
const type = (text: string) => {
  for (const letter of text)
    editor.view.dispatch(editor.state.tr.insertText(letter).setMeta("uiEvent", "input"));
};
const undo = () => editor.commands.undo();

// --- the shared cases

interface Case {
  name: string;
  text: object;
  live?: number;
  refused?: "shape" | "ids";
}
const cases = JSON.parse(readFileSync("../shared/writing/suggestions.json", "utf8")) as Case[];

describe("as the server sees them", () => {
  test.each(cases.filter(({ live }) => live !== undefined))("$name", ({ text, live }) => {
    start(p("x"));
    const node = schema.nodeFromJSON(text);
    expect(suggestionsIn(node)).toHaveLength(live ?? 0);
    editor.destroy();
    // It is opened as it is, and nothing in it is changed by that.
    editor = makeEditor({ element: document.createElement("div"), text });
    expect(doc().toJSON()).toEqual(node.toJSON());
    // After the next change all that are left are live, and none says two things.
    editor.view.dispatch(editor.state.tr.insertText("x", 1));
    const all = suggestionsIn(doc());
    expect(new Set(all.map(({ id }) => id)).size).toBe(all.length);
    if (!hasMark()) return;
    const stored = JSON.stringify(doc().toJSON());
    for (const [, id = ""] of stored.matchAll(/"suggestion","attrs":\{"id":"(\w+)"/g))
      expect(all.map((one) => one.id)).toContain(id);
  });

  test.each(cases.filter(({ refused }) => refused === "shape"))("$name", ({ text }) => {
    start(p("x"));
    expect(() => makeEditor({ element: document.createElement("div"), text })).toThrow();
  });

  test.each(cases.filter(({ refused }) => refused === "ids"))("$name", ({ text }) => {
    start(p("x"));
    editor.destroy();
    editor = makeEditor({ element: document.createElement("div"), text });
    editor.view.dispatch(editor.state.tr.insertText("x", 1));
    const says = new Map<string, string>();
    const look = (value: unknown): void => {
      if (typeof value !== "object" || value === null) return;
      const { type, attrs } = value as Mark;
      if (type === "suggestion") {
        const { id } = attrs as { id: string };
        const own = JSON.stringify(attrs);
        expect(says.get(id) ?? own).toBe(own);
        says.set(id, own);
      }
      Object.values(value).forEach(look);
    };
    look(doc().toJSON());
  });
});

// --- what is different

test.each<[string, (string | object)[], [string, string]]>([
  ["the whole word", ["I ", for_("did recieve", "did receive")], ["recieve", "receive"]],
  ["whole words at both ends", [for_("begun at", "began it")], ["begun at", "began it"]],
  ["letters that are only added to a word", [for_("the mill", "the mills")], ["", "s"]],
  ["signs beside a word without it", [for_("mill, so", "mill; so")], [",", ";"]],
  [
    "an insertion, without the letter it stands on",
    ["the", for_(" ", " old "), "mill"],
    ["", "old "],
  ],
  ["one before the letter it stands on", [for_("T", "New T")], ["", "New "]],
  ["words that go", ["the ", for_("very "), "old"], ["very ", ""]],
  ["only a comma", ["so", for_("o", "o,")], ["", ","]],
  ["the same letter again", [for_("e", "ee")], ["", "e"]],
  ["whole characters", [for_("a😀b", "a😁b")], ["😀", "😁"]],
  [
    "a look is different too",
    [for_("The Lantern", [words("The Lantern", "italic")])],
    ["The Lantern", "<i>The Lantern</i>"],
  ],
  [
    "only as far as the look differs",
    [for_("in The Lantern", [words("in "), words("The Lantern", "italic")])],
    ["The Lantern", "<i>The Lantern</i>"],
  ],
  [
    "added words, though the letter they stand on is italic by now",
    [for_("e", "e old", "one", italic)],
    ["", " old"],
  ],
  ["the same before it", [for_("o", "an o", "one", bold)], ["", "an "]],
])("only what is different is shown: %s", (_, content, expected) => {
  start(p(...content));
  expect(seen()).toEqual([expected]);
});

test("the rest of a word is known if only a part of it is different", () => {
  start(
    p("They re", for_("cie", "cei"), "ve"),
    p("the mil", for_("l", "ls", "two"), " by it"),
    p("the", for_(" ", " old ", "three"), "mill"),
    p("so", for_("o", "o,", "four")),
  );
  expect(suggestionsIn(doc()).map(({ before, after }) => [before, after])).toEqual([
    ["re", "ve"],
    ["mill", ""],
    ["", ""],
    ["", ""],
  ]);
});

test("those in a footnote are where that is, with its number", () => {
  start(
    p("a", footnote("none", said(words("Nothing.")))),
    p(
      "b",
      footnote("fn", said(words("See "), for_("teh", "the")), said(for_("it", "", "two"))),
      "c",
    ),
    p(for_("z", "y", "three")),
  );
  const [first, second, third] = suggestionsIn(doc());
  expect(ids()).toEqual(["one", "two", "three"]);
  expect(first).toMatchObject({ note: 2, by: "Editor" });
  expect(second).toMatchObject({ note: 2, from: first?.from, to: (first?.from ?? 0) + 1 });
  expect(third?.note).toBeNull();
  expect(doc().nodeAt(first?.from ?? 0)?.type.name).toBe("footnote");
});

// --- deciding

/** For each text what it reads after rejecting all, and after accepting all. */
test.each<[string, object[], string[], string[]]>([
  [
    "one word for another",
    [p("They ", for_("recieve", "receive"), " it.")],
    ["They recieve it."],
    ["They receive it."],
  ],
  ["added words", [p("the", for_(" ", " old "), "mill")], ["the mill"], ["the old mill"]],
  [
    "with looks of their own",
    [
      p(
        "in ",
        for_("the paper", [words("The Lantern", "italic"), words(" of", "bold", "italic")]),
        " May",
      ),
    ],
    ["in the paper May"],
    ["in <i>The Lantern</i><b><i> of</i></b> May"],
  ],
  [
    "across words that look different",
    [
      p(
        on("so ", mark("one", "so it was", "so it is")),
        on("it", bold, mark("one", "so it was", "so it is")),
        on(" was", mark("one", "so it was", "so it is")),
      ),
    ],
    ["so <b>it</b> was"],
    ["so it is"],
  ],
  [
    "notes and stops among the words that go",
    [
      p(
        ...[
          "a ",
          on("old", mark("one", "old red mill", "barn")),
          stop(mark("one", "old red mill", "barn")),
        ],
        ...[
          on(" red", mark("one", "old red mill", "barn")),
          footnote("fn", said(words("So."))),
          on(" mill", mark("one", "old red mill", "barn")),
          ".",
        ],
      ),
    ],
    ["a old! red^ mill."],
    ["a barn!^."],
  ],
  [
    "a note between the letter and the added words",
    [
      p(
        "It stood",
        on(".", mark("one", ".", ". It fell.")),
        marked(footnote("fn", said(words("So."))), mark("one", ".", ". It fell.")),
      ),
    ],
    ["It stood.^"],
    ["It stood.^ It fell."],
  ],
  [
    "a note without it comes after them",
    [p("It stood", for_(".", ". It fell."), footnote("fn", said(words("So."))))],
    ["It stood.^"],
    ["It stood. It fell.^"],
  ],
  [
    "a note first, and added words before it",
    [
      p(
        marked(footnote("fn", said(words("So."))), mark("one", "T", "Once T")),
        for_("T", "Once T"),
        "hen",
      ),
    ],
    ["^Then"],
    ["Once ^Then"],
  ],
  [
    "words before a note in the place of those after it",
    [p(marked(stop(), mark("one", "old", "new")), for_("old", "new"), " mill")],
    ["!old mill"],
    ["new! mill"],
  ],
  [
    "a line break beside them",
    [
      p(
        "a",
        { type: "hardBreak", marks: [mark("one", "b", "b c")] },
        for_("b", "b c"),
        { type: "hardBreak", marks: [mark("one", "b", "b c")] },
        "d",
      ),
    ],
    ["a/b/d"],
    ["a/b c/d"],
  ],
  ["all of a paragraph", [p("a"), p(for_("b c")), p("d")], ["a", "b c", "d"], ["a", "d"]],
  ["the only paragraph", [p(for_("b c"))], ["b c"], [""]],
  ["both of two", [p(for_("a")), p(for_("b", "", "two"))], ["a", "b"], [""]],
  ["a paragraph with a stop in it", [p("a"), p(for_("b"), stop())], ["a", "b!"], ["a", "!"]],
  [
    "a list item, and a quotation",
    [
      p("a"),
      block("bulletList", block("listItem", p(for_("b"))), block("listItem", p("c"))),
      block("blockquote", p(for_("d", "", "two"))),
      p("e"),
    ],
    ["a", "b", "c", "d", "e"],
    ["a", "c", "e"],
  ],
  [
    "a whole list",
    [
      p("a"),
      block(
        "orderedList",
        block(
          "listItem",
          p(for_("b")),
          block("bulletList", block("listItem", p(for_("c", "", "two")))),
        ),
      ),
    ],
    ["a", "b", "c"],
    ["a"],
  ],
  [
    "an item that has a list in it",
    [
      block(
        "orderedList",
        block("listItem", p(for_("b")), block("bulletList", block("listItem", p("c")))),
      ),
    ],
    ["b", "c"],
    ["", "c"],
  ],
  ["beside each other", [p(for_("a", "b"), for_("a", "c", "two"))], ["aa"], ["bc"]],
])("all are rejected, or accepted: %s", (_, content, rejected, accepted) => {
  start(...content);
  const before = doc();
  const count = suggestionsIn(before).length;
  expect(rejectAll(editor)).toBe(count);
  expect(reads()).toEqual(rejected);
  expect(hasMark()).toBe(false);
  undo();
  expect(doc().eq(before)).toBe(true);
  expect(acceptAll(editor)).toBe(count);
  expect(reads()).toEqual(accepted);
  expect(hasMark()).toBe(false);
  const after = doc();
  doc().check();
  // As one step, and again.
  undo();
  expect(doc().eq(before)).toBe(true);
  editor.commands.redo();
  expect(doc().eq(after)).toBe(true);
  // One after another it is the same.
  undo();
  for (const { id } of suggestionsIn(before)) expect(accept(editor, id)).toBe(true);
  expect(doc().eq(after)).toBe(true);
});

test("each is a step of its own to undo, and not one with the typing beside it", () => {
  start(p("a ", for_("b", "c"), " d ", for_("e", "f", "two"), " g"));
  select(at("a", true));
  type("x");
  accept(editor, the("one"));
  reject(editor, the("two"));
  type("y");
  expect(reads()).toEqual(["axy c d e g"]);
  undo();
  expect(reads()).toEqual(["ax c d e g"]);
  expect(ids()).toEqual([]);
  undo();
  expect(ids()).toEqual(["two"]);
  undo();
  expect(seen()).toEqual([
    ["b", "c"],
    ["e", "f"],
  ]);
  expect(accept(editor, "nothere00000")).toBe(false);
});

test("nothing is decided in a text that is only read", () => {
  start(p(for_("b", "c")));
  editor.setEditable(false);
  expect([accept(editor, the("one")), rejectAll(editor)]).toEqual([false, 0]);
  expect(ids()).toEqual(["one"]);
});

test("the new words have the private marks and tags of those they replace", () => {
  const [one, both] = [mark("one", "old Tom", "young Tom"), [like("liked", "good"), tag("tom")]];
  start(
    p(on("Tomas", ...both, mark("two", "Tomas", "Thomas")), " came."),
    p(on("old ", one), on("Tom", tag("name"), one), " left."),
    p(on("see me", like("whole")), on(".", like("whole"), mark("four", ".", ". Now."))),
    p(on("Av", tag("avery")), on("er", tag("avery"), mark("five", "er", "ery")), " sang."),
  );
  acceptAll(editor);
  expect(tagsOf(doc()).map(({ excerpt }) => excerpt)).toEqual(["Thomas", "Tom", "Avery"]);
  expect(marksOf(doc()).map(({ excerpt, note }) => [excerpt, note])).toEqual([
    ["Thomas", "good"],
    ["see me. Now.", ""],
  ]);
  expect(reads()).toEqual(["Thomas came.", "young Tom left.", "see me. Now.", "Avery sang."]);
});

test("no note of a private mark is lost when one word comes for two", () => {
  const own = mark("one", "red mill", "barn");
  start(
    p(
      on("red", like("red", "Which red?"), own),
      on(" ", own),
      on("mill", like("mill", "Whose?"), own),
      ".",
    ),
  );
  acceptAll(editor);
  expect(marksOf(doc())).toMatchObject([{ excerpt: "barn", note: "Which red?\nWhose?" }]);
});

const reEdit = (id: string, note = ""): Mark => ({ ...like(id, note), type: "reEdit" });
const comeBack = (id: string, note = ""): Mark => ({ ...like(id, note), type: "comeBack" });
/** The places to come back to, with their notes. */
const stops = () =>
  marksOf(doc())
    .filter(({ on }) => on === "place")
    .map(({ id, note }) => [id.replace(/0+$/, ""), note]);

test("the note of a private mark whose words are only taken away stays in their place", () => {
  start(
    heading(1, "One", "h1"),
    p("The ", for_("old ", "", "one", like("a", "Which?")), "mill"),
    p(for_("All of it.", "", "two", comeBack("b"))),
    p("A ", for_("small ", "", "three", like("c")), "barn"),
    p("A ", for_("small ", "", "four", reEdit("d")), "barn"),
    p("A ", for_("red ", "", "five", reEdit("e", "Too many"), like("f", "Good")), "barn"),
    // It stands on other words too, so nothing of it is lost.
    p("A ", for_("big ", "", "six", like("g", "Big?")), on("barn", like("g", "Big?"))),
  );
  const before = doc().toJSON() as object;
  expect(acceptAll(editor)).toBe(6);
  expect(reads()).toEqual(["One", "The !mill", "!", "A barn", "A barn", "A !!barn", "A barn"]);
  expect(stops().sort()).toEqual([
    ["a", "Which?"],
    ["b", ""],
    ["e", "Too many"],
    ["f", "Good"],
  ]);
  expect(marksOf(doc()).filter(({ on }) => on === "words")).toMatchObject([
    { excerpt: "barn", note: "Big?" },
  ]);
  undo();
  expect(doc().toJSON()).toEqual(before);
  expect(accept(editor, the("one"))).toBe(true);
  expect(stops()).toEqual([["a", "Which?"]]);
});

test("one mark on words that all go, in several places, leaves one place to come back to", () => {
  start(
    p(
      "A ",
      for_("b ", "", "one", like("a", "Why?")),
      "c ",
      for_("d ", "", "two", like("a", "Why?")),
      "e",
    ),
  );
  acceptAll(editor);
  expect(reads()).toEqual(["A !c e"]);
  expect(stops()).toEqual([["a", "Why?"]]);
});

test("a private mark on a footnote that goes with its words leaves its note", () => {
  const note = footnote("fn", said(for_("No.")));
  start(p("They sang", marked(note, comeBack("a", "Ask Tom")), "."));
  acceptAll(editor);
  expect(reads()).toEqual(["They sang!."]);
  expect(stops()).toEqual([["a", "Ask Tom"]]);
});

test("two notes that are too long for one mark are both kept", () => {
  const [red, whose] = ["r".repeat(1_500), "w".repeat(1_500)];
  const own = mark("one", "red mill", "barn");
  start(
    p(
      "A ",
      on("red", like("red", red), own),
      on(" ", own),
      on("mill", like("mill", whose), own),
      ".",
    ),
  );
  acceptAll(editor);
  expect(
    marksOf(doc())
      .map(({ note }) => note)
      .sort(),
  ).toEqual([red, whose]);
  expect(reads()).toEqual(["A barn!."]);
  undo();
  expect(marksOf(doc())).toHaveLength(2);
});

test("of three marks on one new word the notes are in one, and none is there twice", () => {
  const own = mark("one", "old red mill", "barn");
  start(
    p(
      ...[on("old ", like("a", "A"), own), on("red ", like("b", "B"), own)],
      on("mill", like("c", "C"), own),
    ),
  );
  acceptAll(editor);
  expect(reads()).toEqual(["barn"]);
  expect(marksOf(doc())).toMatchObject([{ excerpt: "barn", note: "A\nB\nC" }]);
});

test("one id twice in the same line is for neither of them", () => {
  start(p(for_("teh", "the"), " and ", for_("teh", "the")));
  expect(ids()).toEqual([]);
});

test("a photo between two suggestions stays as it is, and one on both sides of it is stale", () => {
  const shown = photo(1, "one", { size: "page" });
  start(p(for_("teh", "the")), shown, p(for_("adn", "and", "two")));
  expect(acceptAll(editor)).toBe(2);
  expect(reads()).toEqual(["the", "and"]);
  expect(doc().child(1).toJSON()).toEqual(shown);
  editor.destroy();
  start(p(for_("teh", "the")), shown, p(for_("teh", "the")));
  expect(ids()).toEqual([]);
});

test("one that is live again as the other with its id went is drawn", () => {
  start(p(for_("a", "b", "one")), p(for_("c", "d", "two")), p(for_("c", "d", "two")));
  expect(editor.view.dom.querySelectorAll("ins")).toHaveLength(1);
  const { tr } = editor.state;
  editor.view.dispatch(tr.delete(doc().child(0).nodeSize, doc().child(0).nodeSize * 2));
  expect(ids()).toEqual(["one", "two"]);
  expect(editor.view.dom.querySelectorAll("ins")).toHaveLength(2);
});

test("a private mark is only on the words that it was on, if they are there again", () => {
  const own = mark("one", "the old mill", "an old barn");
  start(p(on("the ", own), on("old", like("liked"), own), on(" mill", own)));
  acceptAll(editor);
  expect(marksOf(doc())).toMatchObject([{ excerpt: "old" }]);
});

// --- in a footnote

test("in a footnote only that one is changed", () => {
  const own = (text: string, id: string, now: string) => on(text, tag("zoe"), mark(id, text, now));
  start(
    p(
      ...[
        "a",
        footnote(
          "fn",
          said(words("See "), own("Zoe", "one", "Zoë"), words(" there")),
          said(for_("no", "", "two"), words("w")),
        ),
      ],
      ...["b", footnote("other", said(for_("x", "y", "three")))],
    ),
  );
  const other = partsNow(1);
  accept(editor, the("one"));
  accept(editor, the("two"));
  expect(partsNow()).toEqual([
    said(words("See "), on("Zoë", tag("zoe")), words(" there")),
    said(words("w")),
  ]);
  expect(partsNow(1)).toBe(other);
  expect(reads()).toEqual(["a^b^"]);
  undo();
  expect(ids()).toEqual(["two", "three"]);
  reject(editor, the("three"));
  expect(partsNow(1)).toEqual([said(words("x"))]);
});

test("a part of a footnote in which nothing is left goes, and so does a footnote", () => {
  start(p("a", footnote("fn", said(for_("no")), said(for_("so", "", "two"))), "b"));
  const [first] = suggestionsIn(doc());
  expect(first !== undefined && takesNote(editor, first)).toBe(false);
  accept(editor, the("one"));
  expect(partsNow()).toEqual([said(for_("so", "", "two"))]);
  const [last] = suggestionsIn(doc());
  expect(last !== undefined && takesNote(editor, last)).toBe(true);
  accept(editor, the("two"));
  expect(reads()).toEqual(["ab"]);
  undo();
  expect(partsNow()).toHaveLength(1);
});

test("one for which its footnote has no room stays, and the others are decided", () => {
  const long = "x".repeat(9_990);
  start(p(for_("a", "b", "two"), footnote("fn", said(words(long), for_("y", "y".repeat(50))))));
  expect(accept(editor, the("one"))).toBe(false);
  expect(acceptAll(editor)).toBe(1);
  expect(ids()).toEqual(["one"]);
  expect(reads()).toEqual(["b^"]);
});

test("words in a footnote that were changed there have no suggestion any more", () => {
  start(p("a", footnote("fn", said(words("See "), for_("teh", "the"), words(".")))));
  const [part] = partsNow();
  const { marks } = for_("teh", "the");
  changeNote(editor, the("fn"), {
    parts: [{ ...part, type: "words", content: [{ type: "text", text: "tehx", marks }] }],
  });
  expect(partsNow()).toEqual([said(words("tehx"))]);
  undo();
  expect(ids()).toEqual(["one"]);
});

// --- when the words are changed

test("typing beside the words is not in them", () => {
  start(p(for_("teh", "the"), " mill"));
  select(at("teh"));
  type("So ");
  select(at("teh", true));
  type("s");
  expect(reads()).toEqual(["So tehs mill"]);
  expect(seen()).toEqual([["teh", "the"]]);
  accept(editor, the("one"));
  expect(reads()).toEqual(["So thes mill"]);
});

test.each<[string, () => void, string]>([
  [
    "typing in them",
    () => {
      select(at("teh") + 1);
      type("x");
    },
    "a txeh mill",
  ],
  [
    "taking out a letter",
    () => {
      editor.view.dispatch(editor.state.tr.delete(at("teh"), at("teh") + 1));
    },
    "a eh mill",
  ],
  [
    "typing over them",
    () => {
      select(at("teh"), at("teh", true));
      type("the");
    },
    "a the mill",
  ],
  [
    "putting others in their place",
    () => {
      editor.view.dispatch(editor.state.tr.insertText("TEH", at("teh"), at("teh", true)));
    },
    "a TEH mill",
  ],
  [
    "pasting in them",
    () => {
      select(at("teh") + 1);
      editor.view.pasteText("x");
    },
    "a txeh mill",
  ],
])("%s takes the suggestion off, and undo brings it back", (_, change, after) => {
  start(p("a ", for_("teh", "the"), " mill"));
  const before = doc();
  change();
  expect(reads()).toEqual([after]);
  expect(hasMark()).toBe(false);
  while (editor.can().undo()) undo();
  expect(doc().eq(before)).toBe(true);
  expect(ids()).toEqual(["one"]);
});

test("a paragraph that is divided in the words has none, and one divided beside them has", () => {
  start(p("a ", for_("teh", "the"), " mill"));
  select(at("teh", true));
  editor.commands.splitBlock();
  type("x");
  expect(ids()).toEqual(["one"]);
  select(at("teh") + 1);
  editor.commands.splitBlock();
  expect(hasMark()).toBe(false);
  undo();
  expect(ids()).toEqual(["one"]);
});

test("one that was done by hand is gone", () => {
  start(p("in ", for_("The Lantern", [words("The Lantern", "italic")]), "."));
  select(at("The Lantern"), at("The Lantern", true));
  editor.commands.toggleMark("italic");
  expect(hasMark()).toBe(false);
  undo();
  expect(ids()).toEqual(["one"]);
});

test("a note that is put in the middle of the words leaves them as they are", () => {
  start(p("a ", for_("old mill", "barn"), "."));
  select(at("old", true));
  insertFootnote(editor, [said(words("So.")) as FootnoteAttrs["parts"][number]]);
  expect(ids()).toEqual(["one"]);
  accept(editor, the("one"));
  expect(reads()).toEqual(["a barn^."]);
});

// --- copying and moving

const over = (from: string, to = from) => {
  select(at(from), at(to, true));
};

test("what is copied has none, for this page and for any other program", () => {
  start(
    p("a ", for_("teh", "the"), " mill", footnote("fn", said(for_("no", "yes", "two")))),
    p("end"),
  );
  select(1, at("mill", true) + 1);
  const html = toClipboard(editor.view.dom, "copy");
  expect(html).not.toContain("suggestion");
  expect(html).not.toContain("yes");
  select(at("end", true));
  editor.view.pasteHTML(html);
  expect(ids()).toEqual(["one", "two"]);
});

test("what is cut keeps them, and a second paste has them with ids of its own", () => {
  start(
    p("a ", for_("teh", "the"), " mill", footnote("fn", said(for_("no", "yes", "two")))),
    p("end"),
  );
  select(1, at("mill", true) + 1);
  const html = toClipboard(editor.view.dom, "cut");
  editor.commands.deleteSelection();
  expect(ids()).toEqual([]);
  select(at("end", true));
  editor.view.pasteHTML(html);
  expect(ids()).toEqual(["one", "two"]);
  editor.view.pasteHTML(html);
  const all = suggestionsIn(doc()).map(({ id }) => id);
  expect([all.length, new Set(all).size]).toEqual([4, 4]);
  expect(all.slice(0, 2)).toEqual([the("one"), the("two")]);
});

test("a part of the words that is cut has none, and neither has the rest", () => {
  start(p("a ", for_("old mill", "barn"), "."), p("end"));
  over("old");
  const html = toClipboard(editor.view.dom, "cut");
  editor.commands.deleteSelection();
  expect(hasMark()).toBe(false);
  select(at("end", true));
  editor.view.pasteHTML(html);
  expect(hasMark()).toBe(false);
});

test("a second one with the same id, as from another window, gets its own", () => {
  start(p(for_("teh", "the")), p("x"));
  const { tr } = editor.state;
  editor.view.dispatch(
    tr.insert(doc().content.size, editor.schema.nodeFromJSON(p(for_("teh", "the")))),
  );
  const [first, second] = suggestionsIn(doc()).map(({ id }) => id);
  expect(first).toBe(the("one"));
  expect(second).toMatch(/^[a-z0-9]{12}$/);
  expect(second).not.toBe(first);
});

test("what any page says of one is checked as the server does", () => {
  start(p("x"));
  const paste = (attrs: unknown) => {
    const says = JSON.stringify(attrs).replaceAll('"', "&quot;");
    editor.view.pasteHTML(
      `<p data-pm-slice="1 1 []">a <span data-suggestion="${says}">teh</span></p>`,
    );
  };
  const good = { id: the("one"), by: "", was: "teh", words: [words("the")] };
  for (const bad of [
    ...[null, {}, { ...good, id: "x" }, { ...good, was: "" }, { ...good, more: 1 }],
    { ...good, by: "x".repeat(101) },
    { ...good, words: [words("a", "code")] },
    { ...good, words: [{ type: "stop" }] },
  ]) {
    paste(bad);
    expect(hasMark()).toBe(false);
  }
  paste(good);
  expect(seen()).toEqual([["teh", "the"]]);
});

test("read as from another page, words from here keep theirs", () => {
  start(p("x"));
  const says = JSON.stringify(for_("teh", 'the "one"').marks[0]?.attrs).replaceAll('"', "&quot;");
  const html = cleanHtml(`<p style="x">a <span data-suggestion="${says}"><b>teh</b></span> b</p>`);
  editor.view.pasteHTML(html);
  expect(suggestionsIn(doc())).toHaveLength(1);
});

test("copied from a page that has no editor, there are none", () => {
  start(p("x"));
  const text = block(
    "doc",
    p("a ", for_("teh", "the"), footnote("fn", said(for_("no", "yes", "two")))),
  ) as unknown as Doc;
  expect(asHtml(text)).not.toMatch(/suggestion|yes/);
  expect(plainWords(text)).toContain("a teh[1]");
});

test("a comparison takes them for no change of the words, and tells how many each has", () => {
  start(p("x"));
  const text = (...content: (string | object)[]) => block("doc", p(...content)) as unknown as Doc;
  const plain = text("a teh", footnote("fn", said(words("no way"))), " mill");
  const full = text(
    "a ",
    for_("teh", "the"),
    footnote("fn", said(for_("no", "yes", "two"), words(" way"))),
    " mill",
  );
  const none = { changes: 0, isOther: false };
  expect(compare(plain, full)).toMatchObject({ ...none, suggested: { old: 0, now: 2 } });
  expect(compare(full, plain)).toMatchObject({ ...none, suggested: { old: 2, now: 0 } });
  expect(compare(full, structuredClone(full))).toMatchObject({ ...none, suggested: null });
});

// --- on the page

const dom = (selector: string) =>
  [...editor.view.dom.querySelectorAll(selector)].map(({ textContent }) => textContent);

test("the words that go are marked, and the new ones stand after them, and are not in the text", () => {
  start(
    p("They ", for_("recieve", "receive"), " it", for_("s", "s,", "two")),
    p("a", for_("b", "", "three")),
  );
  expect(dom(".suggested-gone")).toEqual(["recieve", "b"]);
  expect(dom("ins")).toEqual(["receive", ","]);
  expect(dom(".suggested-small")).toEqual([","]);
  expect(dom(".suggested .sr-only")).toEqual([
    ...[" suggested to go, suggested: ", " suggested: ", " suggested to go "],
  ]);
  expect(doc().textContent).toBe("They recieve itsab");
  for (const box of editor.view.dom.querySelectorAll<HTMLElement>(".suggested"))
    expect(box.contentEditable).toBe("false");
});

test("a footnote with one is marked at its number", () => {
  start(p("a", footnote("fn", said(for_("b", "c"))), footnote("other", said(words("d")))));
  const [first, second] = editor.view.dom.querySelectorAll(".note-number");
  expect(first?.className).toContain("note-suggested");
  expect(second?.className).not.toContain("note-suggested");
});

const now = () => currentIn(editor.state)?.id.replace(/0+$/, "") ?? null;

test("the current one is the next after the cursor, the one the cursor is in, or the chosen one", () => {
  start(
    p("aa ", for_("b", "c"), " d ", for_("e", "f", "two")),
    p("g", footnote("fn", said(for_("h", "i", "three"))), "j"),
  );
  expect(now()).toBe("one");
  select(at("d"));
  expect(now()).toBe("two");
  select(at("b"));
  expect(now()).toBe("one");
  // From then on it stays, wherever the cursor goes.
  select(at("j", true));
  expect(now()).toBe("one");
  select(at("j"));
  expect(now()).toBe("three");
  choose(editor, the("two"));
  expect(now()).toBe("two");
  expect(dom(".suggested-now")).toEqual(["e", ""]);
});

test("after a decision the next is current, after the last the first, and undo shows what it was", () => {
  start(p(for_("a", "b"), " ", for_("c", "d", "two"), " ", for_("e", "f", "three")));
  choose(editor, the("two"));
  accept(editor, the("two"));
  expect(now()).toBe("three");
  accept(editor, the("three"));
  expect(now()).toBe("one");
  undo();
  expect(now()).toBe("three");
  undo();
  expect(now()).toBe("two");
  rejectAll(editor);
  expect(now()).toBeNull();
  undo();
  expect(now()).toBe("one");
});

test("a selection is not in the way, and is where it was", () => {
  start(heading(1, "One two", "sec"), p("a ", for_("old mill", "barn"), " b ", needed("n")));
  select(1, at("mill", true));
  acceptAll(editor);
  expect(reads()).toEqual(["One two", "a barn b ?"]);
  expect(doc().firstChild?.type.name).toBe("heading");
});

// --- many

const many = (count: number, hasSuggestions = true) =>
  Array.from({ length: count }, (_, index) =>
    p(
      `Line ${index} has words and `,
      hasSuggestions ? for_("recieve", "receive", `s${index}x`) : "recieve",
      " and goes on for a while, as lines do.",
    ),
  );

test("400 are decided in one step, and each paragraph is looked through once", () => {
  start(...many(400));
  const list = suggestionsIn(doc());
  expect(list).toHaveLength(400);
  select(at("Line 200"), at("Line 300"));
  const began = performance.now();
  expect(acceptAll(editor)).toBe(400);
  // It is far less in a browser. See e2e/suggestions.spec.ts.
  expect(performance.now() - began).toBeLessThan(5_000);
  expect(reads()[399]).toBe("Line 399 has words and receive and goes on for a while, as lines do.");
  undo();
  expect(suggestionsIn(doc())).toHaveLength(400);
  // Of what was not changed even the places in the line are the same.
  const before = suggestionsIn(doc())[300]?.gone;
  select(at("Line 1 "));
  type("x");
  expect(suggestionsIn(doc())[300]?.gone).toBe(before);
});

test("no node is another after it was only looked at", () => {
  start(...many(3));
  const before: Node = doc();
  select(at("recieve") + 1);
  choose(editor, the("s1x"));
  expect(doc()).toBe(before);
});

test("whatever is changed, the look is the same as if it was made anew", () => {
  start(
    p("one ", for_("teh", "the"), " mill"),
    p("nothing"),
    p("two ", for_("a", "", "b"), footnote("fn", said(for_("no", "yes", "c")))),
    p("three ", for_("x", "xy", "d")),
  );
  /** Of all that the plugins for it draw. */
  const drawn = (state: Editor["state"]) =>
    state.plugins
      .flatMap((plugin) => {
        const set = plugin.props.decorations?.call(plugin, state);
        return set instanceof DecorationSet ? set.find() : [];
      })
      .map((one) => {
        const { type, from, to } = one as unknown as {
          type: { attrs?: { class?: string }; spec: { key?: string } };
          from: number;
          to: number;
        };
        return `${from} ${to} ${type.attrs?.class ?? type.spec.key ?? ""}`;
      })
      .filter((one) => /sugg|now|\["/.test(one))
      .sort();
  const isAsNew = () => {
    const { state } = editor;
    const fresh = makeEditor({
      element: document.createElement("div"),
      text: doc().toJSON() as object,
    });
    // The current one is chosen by what was done before.
    const own = (all: string[]) => all.filter((one) => !one.includes("now"));
    expect(own(drawn(state))).toEqual(own(drawn(fresh.state)));
    fresh.destroy();
    const now = drawn(state).filter((one) => one.includes("now"));
    expect(now.length > 0).toBe(suggestionsIn(state.doc).length > 0);
  };
  const { view } = editor;
  const change = (make: (tr: Editor["state"]["tr"]) => unknown) => {
    const { tr } = editor.state;
    make(tr);
    view.dispatch(tr);
    isAsNew();
  };
  isAsNew();
  change((tr) => tr.insertText("so ", 1));
  change((tr) => tr.insertText("so ", tr.doc.child(0).nodeSize + 1));
  // The first paragraph once more at the end, and then only that.
  change((tr) => tr.insert(tr.doc.content.size, tr.doc.child(0)));
  change((tr) => tr.delete(0, tr.doc.child(0).nodeSize));
  change((tr) => tr.split(tr.doc.child(0).nodeSize + 3));
  change((tr) => tr.delete(1, 4));
  for (let step = 0; step < 6; step++) {
    undo();
    isAsNew();
  }
  editor.commands.redo();
  isAsNew();
  expect(acceptAll(editor)).toBeGreaterThan(0);
  isAsNew();
  undo();
  isAsNew();
});
