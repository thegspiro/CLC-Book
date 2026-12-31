import { afterEach, expect, test, vi } from "vitest";
import { DOMParser } from "@tiptap/pm/model";
import { block, cited, everyKind, footnote, line, needed, photo, said, words } from "./sampleText";
import { asHtml, copyWords, plainWords } from "./copyWords";
import { NOTED } from "./notes";
import { cleanHtml } from "./paste";
import { noteTaken, takeFor } from "./taken";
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

test("a photo is said in words, and pasted here it is the photo again", () => {
  const own = photo(1, "one", {
    size: "page",
    caption: [words("The <old> "), words("hall", "bold")],
  });
  const text = block("doc", own, line(words("One")), photo(2, "two"));
  expect(plainWords(text)).toBe("[Photo: The <old> hall]\n\nOne\n\n[Photo]");
  const page = document.createElement("div");
  page.innerHTML = cleanHtml(asHtml(text) ?? "");
  expect(DOMParser.fromSchema(schema).parse(page).toJSON()).toEqual(text);
  // A chapter with only a photo is not empty, so nothing may be written over it.
  expect(plainWords(block("doc", photo(1, "one"))).trim()).not.toBe("");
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
  expect(page.querySelectorAll("h2, h3, blockquote, ul, ol, hr, br, strong, em")).toHaveLength(13);
  expect(page.querySelectorAll("li")).toHaveLength(5);
  // Only for this page, so that a footnote can be pasted whole.
  const own = / data-(footnote|photo|note-line|source-needed|id|noted)="[^"]*"/g;
  expect(html).not.toContain("Ask who");
  expect(html.replaceAll(own, "")).not.toContain("data-");
  expect(asHtml({ type: "doc", content: [{ type: "text", text: "<b>&" }] })).toBe("&lt;b&gt;&amp;");
  expect(asHtml({ type: "doc", content: [{ type: "new" }] })).toBeNull();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("a source that is needed is copied too, and its note stays in this browser", async () => {
  const copied: Record<string, Blob>[] = [];
  function Item(item: Record<string, Blob>) {
    copied.push(item);
  }
  vi.stubGlobal("ClipboardItem", Item);
  vi.stubGlobal("navigator", { clipboard: { write: () => Promise.resolve() } });
  const text = block(
    "doc",
    line(words("One"), needed("a", "Ask Ruth"), words(" two")),
    line(needed("b")),
  );
  expect(await copyWords(text, "someone")).toBe(true);
  const read = async (type: string) => (await copied[0]?.[type]?.text()) ?? "";
  expect(await read("text/plain")).toBe("One two\n\n");
  const html = await read("text/html");
  expect(html).not.toContain("Ruth");

  // As the editor takes it in.
  const clean = cleanHtml(html);
  const page = document.createElement("div");
  page.innerHTML = clean;
  expect(page.textContent).toBe("One two");
  const [first, second] = Array.from(
    DOMParser.fromSchema(schema).parse(page).content.content,
    ({ content }) => content.content.find(({ type }) => type.name === "sourceNeeded"),
  );
  expect(second?.attrs.note).toBe("");
  expect(first?.attrs.note).toBe(NOTED);
  // It is another one from now on, as what is copied in the editor.
  const id = String(first?.attrs.id);
  expect(id).not.toBe("a".padEnd(12, "0"));
  // For them alone, also once the page is loaded again.
  takeFor("another");
  expect(noteTaken(id)).toBeUndefined();
  takeFor("someone");
  expect(noteTaken(id)).toBe("Ask Ruth");
});
