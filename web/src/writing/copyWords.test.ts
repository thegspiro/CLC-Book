import { expect, test } from "vitest";
import { everyKind } from "./sampleText";
import { asHtml, plainWords } from "./copyWords";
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

test("with the headings, lists, and the like, and without what is private", () => {
  const html = asHtml(everyKind) ?? "";
  const page = document.createElement("div");
  page.innerHTML = html;
  expect(page.querySelectorAll("h2, h3, blockquote, ul, ol, hr, br, strong, em")).toHaveLength(11);
  expect(page.querySelectorAll("li")).toHaveLength(5);
  expect(html).not.toMatch(/data-|Ask who/);
  expect(asHtml({ type: "doc", content: [{ type: "text", text: "<b>&" }] })).toBe("&lt;b&gt;&amp;");
  expect(asHtml({ type: "doc", content: [{ type: "new" }] })).toBeNull();
});
