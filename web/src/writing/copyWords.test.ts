import { expect, test } from "vitest";
import { block, cited, everyKind, footnote, line, needed, said, words } from "./sampleText";
import { asHtml, plainWords } from "./copyWords";
import { byName } from "./notes/words";
import { schema } from "./schema";

test("every word is copied, one paragraph after another", () => {
  const plain = plainWords(everyKind);
  const all: string[] = [];
  schema.nodeFromJSON(everyKind).descendants((node) => {
    if (node.isText) all.push(node.text ?? "");
  });
  let at = 0;
  for (const words of all) {
    at = plain.indexOf(words, at);
    expect(at, words).not.toBe(-1);
    at += words.length;
  }
  expect(plain).toMatch(/\n\n/);
});

test("also those of a text that this page does not know how to show", () => {
  const strange = {
    type: "doc",
    content: [{ type: "new", content: [{ type: "text", text: "a" }] }],
  };
  expect(plainWords(strange)).toBe("a");
});

test("a footnote is its number in brackets, and the notes are lines below", () => {
  const say = byName((id: number) => (id === 1 ? "Ellison, The Hall & the <Bell>" : null));
  const text = block(
    "doc",
    line(words("One"), footnote("a", said(words("Said "), words("so", "italic"))), words(" two")),
    line(footnote("b", cited(1, "12", { prefix: "See", suffix: ", and after" }), cited(2))),
    line(needed("c", "secret")),
  );
  const last = "[2] See Ellison, The Hall & the <Bell>, p. 12, and after a source";
  expect(plainWords(text, say)).toBe(`One[1] two\n\n[2]\n\n\n\n[1] Said so\n${last}`);
  const page = document.createElement("div");
  page.innerHTML = asHtml(text, say) ?? "";
  expect(page.innerHTML).not.toContain("secret");
  expect(Array.from(page.querySelectorAll("p"), (one) => one.textContent)).toEqual([
    ...["One[1] two", "[2]", "", "[1] Said so", last],
  ]);
  expect(page.querySelector("sup")?.nextSibling?.textContent).toBe(" two");
});

test("also those of a footnote that this page does not know, which is not in the HTML", () => {
  const strange = { type: "map", content: [{ type: "text", text: "a place" }] };
  const text = block("doc", line(words("One"), footnote("a", strange)));
  expect(plainWords(text)).toBe("One[1]\n\n[1] a place");
  expect(asHtml(text)).toBeNull();
});

test("with the headings, lists, and the like, and without what is private", () => {
  const html = asHtml(everyKind) ?? "";
  const page = document.createElement("div");
  page.innerHTML = html;
  expect(page.querySelectorAll("h2, h3, blockquote, ul, ol, hr, br, strong, em")).toHaveLength(12);
  expect(page.querySelectorAll("li")).toHaveLength(5);
  // Only for this page, so that a footnote can be pasted whole.
  expect(html.replaceAll(/ data-(footnote|note-line)="[^"]*"/g, "")).not.toMatch(/data-|Ask who/);
  expect(asHtml({ type: "doc", content: [{ type: "text", text: "<b>&" }] })).toBe("&lt;b&gt;&amp;");
  expect(asHtml({ type: "doc", content: [{ type: "new" }] })).toBeNull();
});
