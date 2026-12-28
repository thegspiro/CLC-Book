import { expect, test } from "vitest";
import { everyKind } from "./sampleText";
import { plainWords } from "./copyWords";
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
