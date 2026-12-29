/** Sections that are taken along by cut, copy, and paste. */

import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, beforeEach, expect, test } from "vitest";
import { makeEditor } from "./makeEditor";
import { block, heading, line, words } from "./sampleText";

const p = (text: string) => line(words(text));
const alpha = heading(1, "Alpha", "alpha", { status: "ready", note: "Ask Ann" });
const beta = heading(1, "Beta", "beta", { status: "done", note: "Ask Ben" });
const [A, B] = ["alpha0000000", "beta00000000"];

let editor: Editor;
const start = (...content: object[]) => {
  editor = makeEditor({
    element: document.body.appendChild(document.createElement("div")),
    text: block("doc", ...content),
  });
};
beforeEach(() => {
  start(alpha, p("one"), p("two"), beta, p("gamma"), p("last"));
});
afterEach(() => {
  editor.destroy();
});

/** Before these words, or after them. */
function at(text: string, after = false): number {
  let found = -1;
  editor.state.doc.descendants((node: Node, pos) => {
    const index = (node.text ?? "").indexOf(text);
    if (index !== -1 && found === -1) found = pos + index + (after ? text.length : 0);
  });
  expect(found, text).not.toBe(-1);
  return found;
}
const select = (from: number, to = from) => {
  const { tr, doc } = editor.state;
  editor.view.dispatch(closeHistory(tr.setSelection(TextSelection.create(doc, from, to))));
};
/** As the browser does it: to the clipboard, and then what was selected goes. */
function copy(): string {
  const { view, state } = editor;
  return view.serializeForClipboard(state.selection.content()).dom.innerHTML;
}
function cut(): string {
  const html = copy();
  editor.view.dispatch(editor.state.tr.deleteSelection().setMeta("uiEvent", "cut"));
  return html;
}
const paste = (html: string) => {
  editor.view.dispatch(closeHistory(editor.state.tr));
  editor.view.pasteHTML(html);
  editor.state.doc.check();
};
/** Each block, and of a heading its id, status, and note. */
const look = () =>
  editor.state.doc.children.map((node) => {
    const { id, status, note } = node.attrs as Record<string, string>;
    return node.type.name === "heading"
      ? `# ${node.textContent} ${id} ${status} ${note}`
      : node.isTextblock
        ? node.textContent
        : `${node.type.name}: ${node.textContent}`;
  });
const isAlpha = `# Alpha ${A} ready Ask Ann`;
const isBeta = `# Beta ${B} done Ask Ben`;

/** Undone step by step, it is as it was, and done again it is as it became. */
function undoneAndDone(before: string[], steps: number) {
  const after = look();
  for (let step = 0; step < steps; step++) editor.commands.undo();
  expect(look()).toEqual(before);
  for (let step = 0; step < steps; step++) editor.commands.redo();
  expect(look()).toEqual(after);
}
const whole = [isAlpha, "one", "two", isBeta, "gamma", "last"];

test("down to the start of the next heading, and before a paragraph: no false section", () => {
  select(at("Alpha"), at("Beta"));
  const html = cut();
  expect(html).not.toContain("Ask Ben");
  expect(look()).toEqual([isBeta, "gamma", "last"]);
  select(at("gamma"));
  paste(html);
  expect(look()).toEqual([isBeta, isAlpha, "one", "two", "gamma", "last"]);
  undoneAndDone(whole, 2);
});

test("the same at the end of the text: no section without a title", () => {
  select(at("Alpha"), at("Beta"));
  const html = cut();
  select(at("last", true));
  paste(html);
  expect(look()).toEqual([isBeta, "gamma", "last", isAlpha, "one", "two"]);
  undoneAndDone(whole, 2);
});

test("the same into another chapter: what is typed next is no heading", () => {
  select(at("Alpha"), at("Beta"));
  const html = cut();
  editor.destroy();
  start(p("other"));
  select(at("other", true));
  paste(html);
  editor.view.dispatch(editor.state.tr.insertText("!"));
  expect(look()).toEqual(["other", isAlpha, "one", "two!"]);
});

test("from the title to the end of the last paragraph: the heading goes along, with its id", () => {
  select(at("Alpha"), at("two", true));
  const html = cut();
  expect(look()).toEqual(["", isBeta, "gamma", "last"]);
  undoneAndDone(whole, 1);
  select(at("last", true));
  paste(html);
  expect(look()).toEqual(["", isBeta, "gamma", "last", isAlpha, "one", "two"]);
  undoneAndDone(whole, 2);
});

test("at the start of another heading: each keeps its own", () => {
  select(at("Alpha"), at("two", true));
  const html = cut();
  select(at("Beta"));
  paste(html);
  expect(look()).toEqual(["", isAlpha, "one", "two", isBeta, "gamma", "last"]);
  undoneAndDone(whole, 2);
});

test("at the end of a paragraph, and in the middle of one: a section, and not more words", () => {
  select(at("Alpha"), at("two", true));
  const html = cut();
  select(at("gamma", true));
  paste(html);
  expect(look()).toEqual(["", isBeta, "gamma", isAlpha, "one", "two", "last"]);
  undoneAndDone(whole, 2);
  editor.commands.undo();
  select(at("mma"));
  paste(html);
  expect(look()).toEqual(["", isBeta, "ga", isAlpha, "one", "two", "mma", "last"]);
});

test("in a list it divides the list, and an empty paragraph makes room for it", () => {
  editor.destroy();
  const item = (text: string) => block("listItem", p(text));
  start(alpha, p("one"), block("bulletList", item("x"), item("yz")), line(), p("end"));
  select(at("Alpha"), at("one", true));
  const html = copy();
  select(at("z"));
  paste(html);
  const copied = expect.stringMatching(/^# Alpha (?!alpha0000000)\w{12} ready Ask Ann$/) as string;
  expect(look()).toEqual([
    ...[isAlpha, "one", "bulletList: xy", copied, "one", "bulletList: z", "", "end"],
  ]);
  editor.commands.undo();
  select(at("end") - 2);
  paste(html);
  expect(look()).toEqual([isAlpha, "one", "bulletList: xyz", copied, "one", "end"]);
});

test("pasted over what is selected, and over its own place", () => {
  select(at("Alpha"), at("two", true));
  const html = copy();
  paste(html);
  expect(look()).toEqual(whole);
  select(at("mma"), at("st"));
  paste(html);
  expect(look().slice(4)).toEqual([
    "ga",
    expect.stringMatching(/^# Alpha .* Ask Ann$/) as string,
    ...["one", "two", "st"],
  ]);
});

test("a part of a title takes no note along, and leaves it where it was", () => {
  select(at("pha"), at("one", true));
  expect(copy()).not.toContain("Ask Ann");
  select(at("two"), at("ta"));
  const html = cut();
  expect(html).not.toContain("Ask Ben");
  expect(look()[2]).toBe(`# ta ${B} done Ask Ben`);
});

test("a title without more stays what it is: words", () => {
  select(at("Alpha"), at("Alpha", true));
  const html = copy();
  select(at("gamma"));
  paste(html);
  expect(look()[4]).toBe("Alphagamma");
  select(at("Alpha"), at("Alpha", true));
  editor.commands.deleteSelection();
  expect(look()[0]).toBe(`#  ${A} ready Ask Ann`); // to type another title
});

test("the keys that delete, too", () => {
  select(at("Alpha"), at("two", true));
  editor.commands.keyboardShortcut("Backspace");
  expect(look()).toEqual(["", isBeta, "gamma", "last"]);
  undoneAndDone(whole, 1);
});

/** As a letter comes from the keys. */
const type = (letter: string) => {
  const { tr } = editor.state;
  editor.view.dispatch(tr.insertText(letter).setMeta("uiEvent", "input"));
  editor.state.doc.check();
};

test("typed over a title and more: what is left is words, and the next title keeps its own", () => {
  select(at("Alpha"), at("wo"));
  type("q");
  expect(look()).toEqual(["qwo", isBeta, "gamma", "last"]);
  undoneAndDone(whole, 1);
  editor.commands.undo();
  select(at("Alpha"), at("Beta"));
  type("q");
  expect(look()).toEqual([`# qBeta ${B} done Ask Ben`, "gamma", "last"]);
  undoneAndDone(whole, 1);
  editor.commands.undo();
  select(at("Alpha"), at("ta"));
  type("q");
  expect(look()).toEqual([`# qta ${B} done Ask Ben`, "gamma", "last"]);
  editor.commands.undo();
  select(at("Alpha"), at("Beta", true));
  type("q");
  expect(look()).toEqual(["q", "gamma", "last"]);
});

test("dragged to another place, it stays a section there", () => {
  select(at("Alpha"), at("two", true));
  const { state } = editor;
  const tr = state.tr.deleteSelection();
  const { firstChild, content } = state.doc;
  const moved = content.cut(0, (firstChild?.nodeSize ?? 0) + 10);
  editor.view.dispatch(tr.insert(tr.doc.content.size, moved).setMeta("uiEvent", "drop"));
  expect(look()).toEqual(["", isBeta, "gamma", "last", isAlpha, "one", "two"]);
});

const item = (...content: object[]) => block("listItem", ...content);
const nested = block("bulletList", item(p("outer"), block("bulletList", item(p("inner")))));

test.each([
  ["to the end of the text", "Goal"],
  ["into the same place again", "after"],
])("an item of a list in a list, taken to the start of the next line, is pasted: %s", (_, to) => {
  editor.destroy();
  start(nested, p("after"), p("Goal"));
  select(at("inner"), at("after"));
  const html = cut();
  expect(editor.state.doc.textContent).toBe("outerafterGoal");
  select(at(to));
  paste(html);
  expect(editor.state.doc.textContent).toContain("inner");
});

test("whatever is taken from lists, quotes, and sections can be pasted, with all its words", () => {
  editor.destroy();
  const quote = block("blockquote", p("said"), line(), p("so"));
  start(p("ab"), nested, line(), quote, alpha, p("x"), nested, p("end"));
  const { doc } = editor.state;
  const places: number[] = [];
  doc.descendants(({ isTextblock, content: { size } }, pos) => {
    if (isTextblock)
      for (const by of new Set([0, Math.min(1, size), size])) places.push(pos + 1 + by);
  });
  const wrong: string[] = [];
  for (const from of places)
    for (const to of places) {
      if (to <= from) continue;
      select(from, to);
      const taken = doc.textBetween(from, to);
      const html = copy();
      select(doc.content.size - 1);
      try {
        paste(html);
        if (!editor.state.doc.textContent.endsWith(`end${taken}`))
          wrong.push(`${from}-${to}: ${taken}`);
      } catch (cause) {
        wrong.push(`${from}-${to}: ${String(cause)}`);
      }
      editor.commands.setContent(doc.toJSON() as object);
    }
  expect(wrong).toEqual([]);
});
