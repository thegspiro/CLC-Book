import { expect, test } from "vitest";
import { makeEditor } from "./makeEditor";
import { passageOf, rangeOf, showFound } from "./found";

const t = (text: string, ...marks: string[]) => ({
  ...{ type: "text", text },
  marks: marks.map((type) => ({ type })),
});
const p = (...content: object[]) => ({ type: "paragraph", content });
const stop = { type: "stop", attrs: { id: "stop00000000", note: "" } };
const editorOf = (...content: object[]) =>
  makeEditor({ element: document.createElement("div"), text: { type: "doc", content } });
const at = (block: number, start: number, end: number, words: string) => ({
  ...{ block, start, end, words },
});

test("a place is found across bold words, marks, line breaks, and in quotes", () => {
  const { state } = editorOf(
    p(t("one")),
    {
      type: "blockquote",
      content: [p(t("two")), p(t("the "), t("old", "bold"), stop, t(" hall"))],
    },
    p(t("up"), { type: "hardBreak" }, t("down")),
  );
  const said = (range: ReturnType<typeof rangeOf>) =>
    range === null ? null : state.doc.textBetween(range.from, range.to, "|", "~");
  expect(said(rangeOf(state.doc, at(0, 0, 3, "one")))).toBe("one");
  expect(said(rangeOf(state.doc, at(2, 4, 12, "old hall")))).toBe("old~ hall");
  expect(said(rangeOf(state.doc, at(3, 0, 7, "up down")))).toBe("up~down");
});

test("other words at that place, or no such place, is not found", () => {
  const { state } = editorOf(p(t("one two")));
  expect(rangeOf(state.doc, at(0, 0, 3, "two"))).toBeNull();
  expect(rangeOf(state.doc, at(0, 4, 9, "two"))).not.toBeNull(); // the end of the paragraph
  expect(rangeOf(state.doc, at(0, 20, 23, "two"))).toBeNull();
  expect(rangeOf(state.doc, at(5, 0, 3, "one"))).toBeNull();
  expect(rangeOf(state.doc, { block: null, start: 0, end: 3, words: "one" })).toBeNull();
});

test("the words are shown until something is written", () => {
  const editor = editorOf(p(t("one two")));
  const shown = () => editor.view.dom.querySelector(".found")?.textContent;
  const range = rangeOf(editor.state.doc, at(0, 4, 7, "two"));
  if (range === null) throw new Error("not found");
  editor.view.dispatch(showFound(editor.state.tr, range));
  expect(shown()).toBe("two");
  expect(editor.getText()).toBe("one two");
  editor.view.dispatch(editor.state.tr.insertText("x", 1));
  expect(shown()).toBeUndefined();
  editor.destroy();
});

test("what the browser kept is only used if it is a place", () => {
  const good = at(1, 2, 3, "a");
  expect(passageOf({ passage: good })).toEqual(good);
  expect(passageOf({ passage: { ...good, block: null } })?.block).toBeNull();
  for (const bad of [null, "x", {}, { passage: null }, { passage: { ...good, start: -1 } }])
    expect(passageOf(bad)).toBeNull();
  expect(passageOf({ passage: { ...good, block: "1" } })).toBeNull();
});
