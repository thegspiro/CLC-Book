/** Texts for the tests, as they are stored. */

export const words = (text: string, ...marks: string[]) => ({
  type: "text",
  text,
  ...(marks.length > 0 ? { marks: marks.map((type) => ({ type })) } : {}),
});
export const line = (...content: object[]) => ({ type: "paragraph", content });
export const block = (type: string, ...content: object[]) => ({ type, content });
export const heading = (level: 1 | 2, title: string, id: string, more: object = {}) => ({
  type: "heading",
  attrs: { level, id: id.padEnd(12, "0"), status: "drafting", note: "", marks: [], ...more },
  content: [words(title)],
});

/** A note of its own, and one that cites a source. */
export const footnote = (id: string, ...parts: object[]) => ({
  type: "footnote",
  attrs: { id: id.padEnd(12, "0"), unsure: false, parts },
});
export const said = (...content: object[]) => ({ type: "words", content });
export const cited = (source_id: number, page: string | null = null, more: object = {}) => ({
  ...{ type: "source", source_id, prefix: "", suffix: "" },
  locator: page === null ? null : { type: "page", value: page },
  ...more,
});
export const needed = (id: string, note = "") => ({
  type: "sourceNeeded",
  attrs: { id: id.padEnd(12, "0"), note },
});

/** Where a photo stands. Without a caption of its own it has that of the library. */
export const photo = (photo_id: number, id: string, more: object = {}) => ({
  type: "photo",
  attrs: { id: id.padEnd(12, "0"), photo_id, size: "text", caption: null, ...more },
});

/** Every kind of text there is. */
export const everyKind = block(
  "doc",
  heading(1, "The first gathering", "gathering", {
    ...{ status: "ready", note: "Ask who tuned the piano" },
  }),
  line(
    words("On a wet Sunday in October, eleven people carried folding chairs into a hall they had "),
    words("rented for the morning. Someone had borrowed a "),
    words("piano", "italic"),
    words(
      ", and her brother spent the first hour tuning it. “Nobody,” he said, “has touched this ",
    ),
    words("since 1977–1980", "bold"),
    words(".”"),
  ),
  line(
    words("Nobody expected it to last the winter."),
    needed("winter", "Ask who said so"),
    words(" By spring there was a list of families."),
    footnote(
      "families",
      said(words("One person could be a "), words("family", "italic"), words(". See")),
      cited(1, "12", { suffix: "and the list itself." }),
    ),
  ),
  block(
    "blockquote",
    line(words("We brought our own chairs, and we took them home again.")),
    line(words("Every week.", "italic")),
  ),
  heading(2, "What they carried", "carried"),
  block(
    "bulletList",
    block("listItem", line(words("Eleven folding chairs"))),
    block(
      "listItem",
      line(words("A piano, which needed")),
      block(
        "orderedList",
        block("listItem", line(words("four people to lift"))),
        block("listItem", line(words("one to say where"))),
      ),
    ),
    block("listItem", line(words("Tea"))),
  ),
  { type: "sceneBreak" },
  photo(12, "hall", {
    size: "half",
    caption: [words("The "), words("old", "italic"), words(" hall")],
  }),
  line(
    words("The second winter was harder. The roof let in the rain,"),
    { type: "hardBreak" },
    words("and then the snow."),
  ),
  heading(1, "Finding a home", "home", { status: "drafting" }),
  line(words("בְּרֵאשִׁית בָּרָא אֱלֹהִים")),
  line(words("Ἐν ἀρχῇ ἦν ὁ λόγος. In spring they moved.")),
);
