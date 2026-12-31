import { createHash } from "node:crypto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../App";
import { fakeServer, me, setWidth } from "../testing";
import { forgetAnswering } from "../transfer/answering";
import { barns, found, importModel, mills, note, sent, weirs } from "../transfer/sample";
import { sendings } from "../transfer/sending";
import type { Found, Import } from "../transfer/types";
import { source } from "../sources/sample";

const site = { public_origin: "https://book.example.org" };

afterEach(() => {
  forgetAnswering();
  sendings.clear();
});

function serve(
  now: Import | null = sent(),
  what?: Found,
  more: Parameters<typeof fakeServer>[0] = {},
) {
  const { model, routes } = importModel(now, what);
  const server = fakeServer({ "GET /me": me, ...routes, ...more });
  return Object.assign(server, { model });
}
async function open(path = "/import", heading: string | RegExp = "What was found") {
  history.replaceState(null, "", path);
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 1, name: heading });
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => {
  fireEvent.click(button(name));
};
const title = (name: string | RegExp) => screen.findByRole("heading", { level: 1, name });
const row = (heading: RegExp) => {
  const item = screen.getByRole("heading", { level: 3, name: heading }).closest("li");
  if (item === null) throw new Error("no such row");
  return within(item);
};
const saved = () => screen.findByText("All answers saved");
const choose = (file: File) => {
  const input = document.querySelector("input[type=file]");
  if (input === null) throw new Error("no field for a file");
  fireEvent.change(input, { target: { files: [file] } });
};
const word = (size = 1000, name = "My book.docx") => {
  const bytes = new Uint8Array(size);
  bytes.set([0x50, 0x4b, 3, 4]);
  return new File([bytes], name);
};

// --- sending

test("a file is chosen, sent, read, and then shown", async () => {
  const server = serve(null, undefined, {
    "PUT /imports/7/file?at=0": () => {
      server.model.now = sent({ state: "reading", bytes: 1000, received: 1000 });
      return { received: 1000 };
    },
  });
  await open("/import", "Bring in a Word file");
  choose(word());
  expect((await title("Reading your file")) === document.activeElement).toBe(true);
  expect(screen.getByText(/You can leave this page/)).toBeTruthy();
  expect(server.bodies["POST /imports"]).toEqual({ file_name: "My book.docx", bytes: 1000 });
  expect(server.names["PUT /imports/7/file?at=0"]).toBe("a");
  server.model.now = sent();
  await waitFor(() => title("What was found"), { timeout: 4000 });
});

test("while it is sent it says how much, and Stop takes it back", async () => {
  const server = serve(null, undefined, {
    "PUT /imports/7/file?at=0": { received: 1_000_000 },
    "PUT /imports/7/file?at=1000000": () => new Promise<object>(() => undefined),
  });
  await open("/import", "Bring in a Word file");
  choose(word(2_500_000));
  await title("Sending your file");
  await screen.findByText("1 MB of 2.5 MB is here.");
  expect(screen.getByRole("progressbar", { name: "My book.docx" })).toHaveProperty("value", 1e6);
  press("Stop");
  await title("Bring in a Word file");
  expect(server.count("POST /imports/7/discard")).toBe(1);
});

test("what is no Word file, or an old one, is said before anything is sent", async () => {
  const server = serve(null);
  await open("/import", "Bring in a Word file");
  choose(new File(["hello"], "x.docx"));
  expect((await screen.findByRole("alert")).textContent).toContain("This is not a Word file");
  choose(new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])], "old.doc"));
  await screen.findByText(/before 2007/);
  expect(server.count("POST /imports")).toBe(0);
});

test.each([
  ["old_or_locked", /opens only with a password/],
  ["damaged", /Something in this file is broken/],
  ["not_word", /This is not a Word file/],
  ["too_big", /This file is too big/],
  ["gave_up", /three times it tried to read this file/],
  ["no_room", /no room left/],
  ["server_error", /went wrong on the server/],
])("a file that failed with %s says why, and another can be sent at once", async (error, words) => {
  const server = serve(sent({ state: "failed", error }), undefined, {
    "PUT /imports/7/file?at=0": () => new Promise<object>(() => undefined),
  });
  await open("/import", "This file could not be read");
  screen.getByText(words);
  choose(word());
  await title("Sending your file");
  const [discard, begin] = ["POST /imports/7/discard", "POST /imports"];
  expect(server.calls.indexOf(discard)).toBeLessThan(server.calls.indexOf(begin));
});

test("after a reload the same file is asked for, and another is not mixed with it", async () => {
  const begun = sent({ state: "sending", received: 1_500_000 });
  const start = new Uint8Array(await word(2_500_000).slice(0, 500_000).arrayBuffer());
  const sum = createHash("sha256").update(start).digest("hex");
  const server = serve(begun, undefined, {
    [`PUT /imports/7/file?at=500000&before=${sum}`]: () => {
      server.model.now = sent({ state: "reading" });
      return { received: 2_500_000 };
    },
  });
  await open("/import", "Your file is not here yet");
  choose(word(10, "Another.docx"));
  await screen.findByText(/“Another.docx” \(1 KB\) is not the file that was begun/);
  choose(word(2_500_000));
  await title("Reading your file");
});

test("with all of it there, it is finished without the file", async () => {
  const server = serve(sent({ state: "sending" }), undefined, {
    "PUT /imports/7/file?at=2500000": () => {
      server.model.now = sent({ state: "reading" });
      return { received: 2_500_000 };
    },
  });
  await open("/import", "Reading your file");
});

test("when the session ends while sending, the page stays and goes on after signing in", async () => {
  let isOut = true;
  const server = serve(null, undefined, {
    "PUT /imports/7/file?at=0": () => {
      if (isOut) return { status: 401, error: "not_signed_in" };
      server.model.now = sent({ state: "reading" });
      return { received: 1000 };
    },
  });
  await open("/import", "Bring in a Word file");
  choose(word());
  await screen.findByRole("dialog");
  await title("Sending your file");
  isOut = false;
  expect(sendings.of("a", 7)?.now().is).toBe("paused");
  act(() => {
    sendings.of("a", 7)?.go();
  });
  await title("Reading your file");
});

test("only an admin finds the way there", async () => {
  serve(null, undefined, { "GET /me": { ...me, role: "contributor" } });
  await open("/import", "There is no page here");
});

// --- the steps

test("the overview says how much is left of each step", async () => {
  serve();
  await open();
  const steps = screen.getAllByRole("listitem").map(({ textContent }) => textContent);
  expect(steps).toEqual([
    "Chapters2 chapters1 without a title",
    "Sources3 sources1 to check",
    "Footnotes6 footnotes6 to check",
    "Places marked ##2 places2 to look at",
    "Pictures2 pictures1 not sharp enough",
    "Also found5 things to know",
  ]);
  fireEvent.click(screen.getByRole("link", { name: "Footnotes" }));
  await title("Footnotes");
});

test("a chapter without a title gets one, and may stay without", async () => {
  const server = serve();
  await open("/import/chapters", "Chapters");
  const field = screen.getByRole("textbox", { name: "Title of chapter 2" });
  expect(field.getAttribute("placeholder")).toBe("Untitled");
  screen.getByText("It begins: “Nobody had asked.”");
  for (const words of ["S", "Spring "]) fireEvent.change(field, { target: { value: words } });
  screen.getByText("Saving…");
  await waitFor(saved, { timeout: 2000 });
  expect(server.model.asked).toEqual([[{ kind: "title", item: "1", value: { title: "Spring" } }]]);
  fireEvent.change(field, { target: { value: "" } });
  await waitFor(
    () => {
      expect(server.model.found.answers).toEqual([]);
    },
    { timeout: 2000 },
  );
});

// --- the footnotes

const inGroup = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });

test("a footnote is confirmed, the next one gets the focus, and it can be taken back", async () => {
  const server = serve();
  await open("/import/footnotes", "Footnotes");
  expect(inGroup("Matched").getAttribute("aria-pressed")).toBe("true");
  const first = row(/^Footnote 1 The first winter/);
  first.getByText("John Smith, Barns of the North, 45.");
  fireEvent.click(first.getByRole("button", { name: /^This is right/ }));
  first.getByText("Confirmed: Barns of the North");
  await waitFor(() => {
    expect(document.activeElement?.textContent).toContain("Smith, Barns, 47.");
  });
  await saved();
  expect(server.model.asked.flat()).toEqual([
    {
      ...{ kind: "note", item: "one000000000" },
      value: {
        ...{ as: "source", work: barns.key, suffix: "" },
        locator: { type: "page", value: "45" },
      },
    },
  ]);
  fireEvent.click(first.getByRole("button", { name: /^Take back/ }));
  first.getByRole("button", { name: /^This is right/ });
  await waitFor(() => {
    expect(server.model.found.answers).toEqual([]);
  });
});

test("it is shown as it will print", async () => {
  serve();
  await open("/import/footnotes", "Footnotes");
  await waitFor(
    () => {
      row(/^Footnote 1 The/).getByText(/\(Mill Press, n\.d\.\), 45\./);
    },
    { timeout: 5000 },
  );
  // The second in a chapter is short, also while the first is not confirmed.
  await waitFor(() => {
    expect(row(/^Footnote 2 The/).getByText("How it will print").nextSibling?.textContent).toBe(
      "Smith, Barns of the North, 47.",
    );
  });
});

test("all on a page are confirmed at once, and undone at once", async () => {
  const many = Array.from({ length: 25 }, (_, at) => note(`n${at}x`, 0, at + 1, `Smith, ${at}.`));
  const server = serve(sent(), found({ notes: many }));
  await open("/import/footnotes", "Footnotes");
  expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(20);
  press("All 20 on this page are right");
  await screen.findByText("20 footnotes confirmed.");
  await waitFor(() => {
    expect(document.activeElement?.textContent).toBe("5 footnotes to check");
  });
  await waitFor(() => {
    expect(server.model.found.answers).toHaveLength(20);
  });
  press("Undo");
  await waitFor(() => {
    expect(server.model.found.answers).toEqual([]);
  });
  expect(document.activeElement?.textContent).toBe("20 of 25 footnotes to check");
});

test("words that would go are shown, and can stand after the source", async () => {
  const server = serve();
  await open("/import/footnotes?group=probable", "Footnotes");
  expect(screen.queryByRole("button", { name: /on this page are right/ })).toBeNull();
  const one = row(/^Footnote 3/);
  one.getByText(/These words would not be printed/);
  fireEvent.click(one.getByRole("button", { name: /^Add them after the source/ }));
  expect(one.queryByText(/These words would not be printed/)).toBeNull();
  await waitFor(() => one.getByText(/9\. She was there\./, { selector: "dd *" }), {
    timeout: 5000,
  });
  fireEvent.click(one.getByRole("button", { name: /^This is right/ }));
  await waitFor(() => {
    expect(server.model.found.answers[0]?.value).toMatchObject({ suffix: ". She was there." });
  });
});

test("a footnote that was not matched gets a source of the file, with its place", async () => {
  const server = serve();
  await open("/import/footnotes?group=unmatched", "Footnotes");
  const one = row(/^Footnote 1/);
  expect(one.queryByRole("button", { name: /^This is right/ })).toBeNull();
  fireEvent.click(one.getByRole("button", { name: /^Choose a source/ }));
  const dialog = within(screen.getByRole("dialog", { name: "Which source is meant?" }));
  fireEvent.change(dialog.getByRole("combobox", { name: "Find a source" }), {
    target: { value: "doe weirs" },
  });
  fireEvent.keyDown(dialog.getByRole("combobox"), { key: "Enter" });
  fireEvent.change(dialog.getByRole("textbox", { name: "Page" }), { target: { value: "12" } });
  fireEvent.click(dialog.getByRole("button", { name: "Use this source" }));
  one.getByText("Confirmed: Weirs");
  await saved();
  expect(server.model.asked.flat()).toEqual([
    {
      ...{ kind: "note", item: "four00000000" },
      value: {
        ...{ as: "source", work: weirs.key, suffix: "" },
        locator: { type: "page", value: "12" },
      },
    },
  ]);
});

test("a source of the library takes all footnotes of the one that was found, and says so", async () => {
  const known = source("book", { title: "Mills and Millers" });
  const library = { "GET /sources": { edition: "18", sources: [known] } };
  const server = serve(sent(), undefined, library);
  await open("/import/footnotes", "Footnotes");
  fireEvent.click(row(/^Footnote 1 The/).getByRole("button", { name: /^Another source/ }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(await dialog.findByRole("option", { name: /Mills and Millers/ }));
  dialog.getByText(/2 other footnotes for the source that was found here/);
  fireEvent.click(dialog.getByRole("button", { name: "Use it for all 3" }));
  await waitFor(() => {
    expect(server.model.found.answers).toEqual([
      { kind: "work", item: barns.key, value: { source_id: known.id } },
      expect.objectContaining({ kind: "note", item: "one000000000" }),
    ]);
  });
});

test("a source of the library that no footnote stands for cannot be put in yet", async () => {
  const known = source("book", { title: "Mills and Millers" });
  serve(sent(), undefined, { "GET /sources": { edition: "18", sources: [known] } });
  await open("/import/footnotes?group=unmatched", "Footnotes");
  press(/^Choose a source/);
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(await dialog.findByRole("option", { name: /Mills and Millers/ }));
  dialog.getByText(/does not speak of this source/);
  fireEvent.click(dialog.getByRole("button", { name: "Keep my words" }));
  await screen.findByText("Your words stay as they are");
});

// --- the sources

test("those with a guess come first, and one is right as it is", async () => {
  const server = serve();
  await open("/import/sources", "Sources");
  const names = screen.getAllByRole("heading", { level: 3 }).map(({ textContent }) => textContent);
  expect(names).toEqual(["Mills", "Barns of the North", "Weirs"]);
  const first = row(/^Mills/);
  first.getByText("Check this one");
  fireEvent.click(first.getByRole("button", { name: /^This is right/ }));
  first.getByText("Checked");
  await saved();
  const { kind, fields } = mills;
  expect(server.model.asked.flat()).toEqual([
    { kind: "work", item: mills.key, value: { kind, fields } },
  ]);
});

test("its matched footnotes are confirmed at once", async () => {
  const server = serve();
  await open("/import/sources", "Sources");
  const one = row(/^Barns/);
  fireEvent.click(one.getByRole("button", { name: /^These 3 footnotes are right/ }));
  one.getByText(/3 footnotes, all confirmed/);
  await waitFor(() => {
    expect(server.model.found.answers).toHaveLength(3);
  });
});

test("a source is changed in its form, and what was typed outlives the dialog", async () => {
  const server = serve();
  await open("/import/sources", "Sources");
  fireEvent.click(row(/^Mills/).getByRole("button", { name: /^Change/ }));
  const form = () => within(screen.getByRole("dialog", { name: "Change this source" }));
  expect(form().queryByText("Notes to yourself")).toBeNull();
  const name = "Title of the book";
  fireEvent.change(form().getByLabelText(name), { target: { value: "The Mills" } });
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(row(/^Mills/).getByRole("button", { name: /^Change/ }));
  expect(form().getByLabelText(name)).toHaveProperty("value", "The Mills");
  fireEvent.click(form().getByRole("button", { name: "Save" }));
  row(/^The Mills/).getByText("Checked");
  await waitFor(() => {
    expect(server.model.found.answers[0]?.value).toMatchObject({ fields: { title: "The Mills" } });
  });
});

test("one that is in the library says what changing it does", async () => {
  const known = source("book", { title: "Barns, as corrected" });
  const works = [{ ...barns, source_id: known.id }, mills, weirs];
  const library = { "GET /sources": { edition: "18", sources: [known] } };
  serve(sent(), found({ works }), library);
  await open("/import/sources", "Sources");
  await screen.findByRole("heading", { level: 3, name: "Barns, as corrected" });
  const one = row(/^Barns, as corrected/);
  one.getByText(/in your sources already/);
  fireEvent.click(one.getByRole("button", { name: /^Change/ }));
  screen.getByText(/a new source is made/);
});

test("two that are the same become one, with the footnotes of both", async () => {
  serve();
  await open("/import/sources", "Sources");
  fireEvent.click(row(/^Barns/).getByRole("button", { name: /^The same as another/ }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.queryByRole("option", { name: /Barns/ })).toBeNull();
  fireEvent.click(dialog.getByRole("option", { name: /Weirs/ }));
  row(/^Barns/).getByText("The same as “Weirs”");
  row(/^Weirs/).getByText(/^3 footnotes/);
  fireEvent.click(row(/^Barns/).getByRole("button", { name: /^Take back/ }));
  row(/^Weirs/).getByText("No footnote cites it");
});

test("a source that is left out lets go of the footnotes that were confirmed for it", async () => {
  const server = serve();
  await open("/import/sources", "Sources");
  fireEvent.click(row(/^Barns/).getByRole("button", { name: /^These 3 footnotes/ }));
  fireEvent.click(row(/^Barns/).getByRole("button", { name: /^Leave it out/ }));
  await screen.findByText(/3 footnotes that you had confirmed for it are as you typed them again/);
  await waitFor(() => {
    expect(server.model.found.answers).toEqual([
      { kind: "work", item: barns.key, value: { skip: true } },
    ]);
  });
  fireEvent.click(screen.getByRole("link", { name: /^Footnotes/ }));
  await title("Footnotes");
  const one = row(/^Footnote 1 The/);
  one.getByText(/You left out the source “Barns of the North”/);
  expect(one.queryByRole("button", { name: /^This is right/ })).toBeNull();
});

// --- the rest

test("a mark for a ## is kept or left out", async () => {
  const server = serve();
  await open("/import/places", "Places marked ##");
  screen.getByText("## year ##", { selector: "mark" });
  press(/^Leave the mark out ## year ##/);
  await screen.findByText("The mark is left out", { selector: "span" });
  press(/^Come back to it/);
  await waitFor(() => {
    expect(server.model.found.answers.map(({ value }) => value)).toEqual([
      { keep: false },
      { keep: true },
    ]);
  });
});

test("the pictures, and which of them are not sharp", async () => {
  serve();
  await open("/import/pictures", "Pictures");
  screen.getByText(/When you bring the book in, these go into your photos/);
  expect(screen.getByRole("img", { name: "The barn" }).getAttribute("src")).toBe(
    "/api/imports/7/pictures/0",
  );
  screen.getByText(/A browser cannot show this kind of picture/);
  screen.getByText("Not sharp enough to print");
});

test("also found: the doubts by their kind, what is kept, and what was left out", async () => {
  serve();
  await open("/import/found", "Also found");
  screen.getByText(/^Comments from Word/);
  screen.getByText("Ask Ruth about this");
  screen.getByText(/^Something here may not have come along/);
  screen.getByText(/^12 marks for the index\. Once the book is in/);
  screen.getByText(/^1 link/);
  press(/^The words under “Contents”/);
  screen.getByText("The first winter 1");
});

// --- what is not saved

test("without a connection the answers stay, are said not to be saved, and are sent again", async () => {
  let isDown = true;
  const server = serve();
  const { "PUT /imports/7/answers": answer } = server.routes;
  server.routes["PUT /imports/7/answers"] = (body) =>
    isDown ? { status: 503, error: "unavailable" } : (answer as (body: unknown) => object)(body);
  await open("/import/footnotes", "Footnotes");
  fireEvent.click(row(/^Footnote 1 The/).getByRole("button", { name: /^This is right/ }));
  expect((await screen.findByRole("alert")).textContent).toContain("is not saved yet");
  row(/^Footnote 1 The/).getByText("Confirmed: Barns of the North");
  isDown = false;
  press("Try now");
  await saved();
  expect(server.model.found.answers).toHaveLength(1);
});

test("when the session ends while checking, the page and the answer stay", async () => {
  let isOut = true;
  const server = serve();
  const { "PUT /imports/7/answers": answer } = server.routes;
  server.routes["PUT /imports/7/answers"] = (body) =>
    isOut ? { status: 401, error: "not_signed_in" } : (answer as (body: unknown) => object)(body);
  await open("/import/footnotes", "Footnotes");
  press(/^All 3 on this page/);
  await screen.findByRole("dialog");
  await title("Footnotes");
  isOut = false;
});

// --- bringing it in, and taking it out

test("it says what is not confirmed, brings it in, and takes it out again", async () => {
  const server = serve(sent(), undefined, {
    "POST /imports/7/take-out": () => {
      server.model.now = sent();
      return {
        stayed: [
          { id: 1, title: "The first winter", in_trash: false },
          { id: 2, title: "", in_trash: true },
        ],
      };
    },
  });
  await open();
  press("Bring it in");
  const dialog = within(screen.getByRole("dialog", { name: "Bring it in?" }));
  dialog.getByText("2 chapters go to the end of your outline. You can take them out again.");
  dialog.getByText(/^6 footnotes are not confirmed/);
  dialog.getByText(/^1 source still has a guess/);
  dialog.getByText(/^1 chapter or page has no title/);
  fireEvent.click(dialog.getByRole("button", { name: "Bring it in" }));
  await title("Your book is in the outline");
  await screen.findByText("2 chapters came in from “My book.docx”.");
  expect(screen.getByRole("link", { name: "Open the outline" }).getAttribute("href")).toBe(
    "/outline",
  );
  press("Take it out again");
  fireEvent.click(button("Take it out"));
  await title("What was found");
  screen.getByText(/Somebody has written in these since/);
  screen.getByText("The first winter");
  screen.getByText(/in the trash already/);
  screen.getByText("Untitled");
});

test("its pictures go into the photos first, so that the chapters come in with them", async () => {
  const server = serve(sent(), undefined, {
    "POST /imports/7/photos/library": { photos: { 0: 1 }, without: [1] },
  });
  await open();
  press("Bring it in");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Bring it in" }));
  await title("Your book is in the outline");
  const [photos, bring] = ["POST /imports/7/photos/library", "POST /imports/7/bring-in"];
  expect(server.bodies[photos]).toEqual({ numbers: [0, 1] });
  expect(server.calls.indexOf(photos)).toBeLessThan(server.calls.indexOf(bring));
  await screen.findByText(/^The file has 2 pictures\./);
  expect(screen.getByRole("link", { name: "Look at the pictures" }).getAttribute("href")).toBe(
    "/photos/from-word",
  );
});

test("the book comes in also if its pictures cannot go into the photos now", async () => {
  const server = serve(sent(), undefined, {
    "POST /imports/7/photos/library": { status: 507, error: "no_room" },
  });
  await open();
  press("Bring it in");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Bring it in" }));
  await title("Your book is in the outline");
  expect(server.count("POST /imports/7/bring-in")).toBe(1);
});

test("if only the answer was lost, the book is in, and is not brought in twice", async () => {
  const server = serve(sent(), undefined, {
    "POST /imports/7/bring-in": () => {
      server.model.now = sent({ state: "brought_in" });
      return { status: 503, error: "unavailable" };
    },
  });
  await open();
  press("Bring it in");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Bring it in" }));
  await title("Your book is in the outline");
  expect(server.count("POST /imports/7/bring-in")).toBe(1);
});

test("the last answers are saved before it is brought in", async () => {
  const server = serve();
  await open("/import/footnotes", "Footnotes");
  press(/^All 3 on this page/);
  press("Bring it in");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Bring it in" }));
  await title("Your book is in the outline");
  const [answers, bring] = ["PUT /imports/7/answers", "POST /imports/7/bring-in"];
  expect(server.calls.indexOf(answers)).toBeGreaterThan(-1);
  expect(server.calls.indexOf(answers)).toBeLessThan(server.calls.indexOf(bring));
});

test("another file takes the place of this one only after asking", async () => {
  const server = serve(sent(), undefined, {
    "PUT /imports/7/file?at=0": () => new Promise<object>(() => undefined),
  });
  await open();
  choose(word());
  screen.getByText(/is kept wherever their words are the same/);
  expect(server.count("POST /imports/7/discard")).toBe(0);
  press("Send it");
  await title("Sending your file");
});

test("on a phone every step has the way back and Bring it in below it", async () => {
  setWidth(24);
  serve();
  await open("/import/places", "Places marked ##");
  expect(screen.queryByRole("navigation", { name: "Steps" })).toBeNull();
  screen.getByRole("link", { name: "What was found" });
  button("Bring it in");
  screen.getByRole("link", { name: "Next: Pictures" });
});

test("the first page tells of suggested changes, if there are any", async () => {
  serve(sent());
  await open();
  expect(screen.queryByText(/suggested change/)).toBeNull();
  cleanup();
  const [one, ...others] = found().pieces;
  if (one === undefined) throw new Error("no pieces");
  const counts = { ...one.counts, suggestions: 12 };
  serve(sent(), found({ pieces: [{ ...one, counts }, ...others] }));
  await open();
  expect(screen.getByText(/^12 suggested changes come along\./)).toBeTruthy();
});

test("a footnote with suggested changes shows them, and says when they do not come along", async () => {
  const changed = {
    ...note("one", 0, 1, "Smith, Barns, 45."),
    suggested: "Smith, Barns, 45. And more.",
  };
  const emptied = { ...note("two", 0, 2, "Smith, Barns, 46."), suggested: "" };
  const plain = note("six", 1, 3, "Smith, Barns, 50.");
  serve(sent(), found({ notes: [changed, emptied, plain] }));
  await open("/import/footnotes", "Footnotes");
  const one = row(/^Footnote 1 /);
  expect(one.getByText(/With the suggested changes:/).textContent).toBe(
    "With the suggested changes: Smith, Barns, 45. And more.",
  );
  const lost = /these changes are not brought along/;
  expect(one.getByText(lost).textContent).toMatch(/^If you confirm/);
  expect(row(/^Footnote 2 /).getByText(/With the suggested changes, nothing is left/)).toBeTruthy();
  expect(row(/^Footnote 3 /).queryByText(/suggested changes/)).toBeNull();
  // Where another source is chosen.
  fireEvent.click(one.getByRole("button", { name: /^Another source/ }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText(/With the suggested changes:/)).toBeTruthy();
  expect(dialog.getByText(lost)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  fireEvent.click(one.getByRole("button", { name: /^This is right/ }));
  expect(row(/^Footnote 1 /).getByText(lost).textContent).toMatch(/^It is confirmed/);
  fireEvent.click(row(/^Footnote 1 /).getByRole("button", { name: /^Take back/ }));
  fireEvent.click(row(/^Footnote 1 /).getByRole("button", { name: /^Keep my words/ }));
  expect(row(/^Footnote 1 /).queryByText(lost)).toBeNull();
  expect(row(/^Footnote 1 /).getByText(/With the suggested changes:/)).toBeTruthy();
});

test("Settings and Export lead there", async () => {
  serve(null);
  await open("/settings", "Viewing");
  expect(screen.getByRole("link", { name: "Bring in a Word file" }).getAttribute("href")).toBe(
    "/import",
  );
  vi.unstubAllGlobals();
});

// --- what went wrong when it was tried with care

const inDialog = () => within(screen.getByRole("dialog"));

test("a wrong file does not cost the one that is being checked", async () => {
  const server = serve();
  await open();
  choose(new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])], "old.doc"));
  press("Send it");
  await screen.findByText(/before 2007/);
  await title("What was found");
  expect(server.count("POST /imports/7/discard")).toBe(0);
});

test("what is not saved yet is saved before another file takes the place of this one", async () => {
  const server = serve(sent(), undefined, {
    "PUT /imports/7/file?at=0": () => new Promise<object>(() => undefined),
  });
  await open("/import/chapters", "Chapters");
  const field = screen.getByRole("textbox", { name: "Title of chapter 2" });
  fireEvent.change(field, { target: { value: "Spring" } });
  fireEvent.click(screen.getByRole("link", { name: "What was found" }));
  await title("What was found");
  choose(word());
  press("Send it");
  await title("Sending your file");
  const [answers, discard] = ["PUT /imports/7/answers", "POST /imports/7/discard"];
  expect(server.calls.indexOf(answers)).toBeGreaterThan(-1);
  expect(server.calls.indexOf(answers)).toBeLessThan(server.calls.indexOf(discard));
});

test("if the other file cannot be begun it says so where one can be chosen again", async () => {
  serve(sent({ state: "failed", error: "damaged" }), undefined, {
    "POST /imports": { status: 507, error: "no_room" },
  });
  await open("/import", "This file could not be read");
  choose(word());
  await title("Bring in a Word file");
  screen.getByText(/no room left/);
});

test("if another window sends one already, that is said beside it", async () => {
  const server = serve(null, undefined, {
    "POST /imports": () => {
      server.model.now = sent({ file_name: "Other.docx" });
      return { status: 409, error: "import_exists" };
    },
  });
  await open("/import", "Bring in a Word file");
  choose(word());
  await title("What was found");
  screen.getByText(/Another Word file is being brought in already/);
});

test("after a second file is brought in, it says that it is in", async () => {
  const server = serve(sent({ state: "brought_in" }), undefined, {
    "PUT /imports/8/file?at=0": () => {
      server.model.now = sent({ id: 8 });
      return { received: 1000 };
    },
    "POST /imports": () => {
      server.model.now = sent({ id: 8, state: "sending", bytes: 1000, received: 0 });
      return server.model.now;
    },
    "GET /imports/8/found": found(),
    "POST /imports/8/bring-in": () => {
      server.model.now = sent({ id: 8, state: "brought_in" });
      return { pieces: [] };
    },
  });
  await open("/import", "Your book is in the outline");
  press("Send another file");
  await title("Bring in a Word file");
  choose(word());
  await title("What was found");
  press("Bring it in");
  fireEvent.click(inDialog().getByRole("button", { name: "Bring it in" }));
  await title("Your book is in the outline");
});

test("that it was taken out is not said of the next file", async () => {
  const server = serve(sent({ state: "brought_in" }), undefined, {
    "PUT /imports/8/file?at=0": () => {
      server.model.now = sent({ id: 8 });
      return { received: 1000 };
    },
    "POST /imports": () => {
      server.model.now = sent({ id: 8, state: "sending", bytes: 1000, received: 0 });
      return server.model.now;
    },
    "GET /imports/8/found": found(),
  });
  await open("/import", "Your book is in the outline");
  press("Take it out again");
  press("Take it out");
  await screen.findByText(/It is out of the outline again/);
  choose(word(1000, "Next.docx"));
  press("Send it");
  await waitFor(() => {
    expect(server.count("GET /imports/8/found")).toBe(1);
  });
  await title("What was found");
  expect(screen.queryByText(/It is out of the outline again/)).toBeNull();
});

test("if the connection drops just when all of it is there, it goes on by itself", async () => {
  let isDown = false;
  const server = serve(null, undefined, {
    "PUT /imports/7/file?at=0": () => {
      server.model.now = sent();
      isDown = true;
      return { received: 1000 };
    },
  });
  const { "GET /imports/current": current } = server.routes;
  server.routes["GET /imports/current"] = () => {
    if (!isDown) return (current as () => object)();
    isDown = false;
    return { status: 503, error: "unavailable" };
  };
  await open("/import", "Bring in a Word file");
  choose(word());
  await waitFor(() => title("What was found"), { timeout: 5000 });
});

test("while another window sends it, this one says so and follows", async () => {
  const server = serve(sent({ state: "sending", received: 1_000_000 }));
  await open("/import", "Your file is not here yet");
  screen.getByText(/If another window is still sending it/);
  server.model.now = sent({ state: "sending", received: 2_000_000 });
  await screen.findByText("2 MB of 2.5 MB is here.", undefined, { timeout: 4000 });
  server.model.now = sent();
  await waitFor(() => title("What was found"), { timeout: 4000 });
});

test("it is not brought in when one of the last answers was refused", async () => {
  const server = serve(sent(), undefined, {
    "PUT /imports/7/answers": (body) =>
      (body as { answers: unknown[] }).answers.length === 0
        ? { answers: [] }
        : { status: 422, error: "bad_answer" },
  });
  await open("/import/footnotes", "Footnotes");
  fireEvent.click(row(/^Footnote 1 The/).getByRole("button", { name: /^This is right/ }));
  press("Bring it in");
  fireEvent.click(inDialog().getByRole("button", { name: "Bring it in" }));
  await inDialog().findByText(/could not accept one of your answers/);
  expect(server.count("POST /imports/7/bring-in")).toBe(0);
  fireEvent.click(inDialog().getByRole("button", { name: "Not yet" }));
  // It says which, also after the next answer.
  screen.getByText(/It was about footnote 1 in “The first winter”/);
});

test("what comes too late is said, on the page that shows why", async () => {
  const server = serve(sent(), undefined, {
    "PUT /imports/7/answers": () => {
      server.model.now = sent({ state: "brought_in" });
      return { status: 409, error: "brought_in" };
    },
  });
  await open("/import/footnotes", "Footnotes");
  press(/^All 3 on this page/);
  await title("Your book is in the outline");
  screen.getByText(/What you decided last in this window was not kept/);
});

test("a change that was typed and not saved is not forgotten", async () => {
  serve();
  await open("/import/sources", "Sources");
  fireEvent.click(row(/^Mills/).getByRole("button", { name: /^Change/ }));
  const field = () => inDialog().getByLabelText("Title of the book");
  fireEvent.change(field(), { target: { value: "The Mills" } });
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  row(/^Mills/).getByText(/You typed changes here that are not saved/);
  press("Bring it in");
  inDialog().getByText(/^1 source has changes that you typed and did not save/);
  fireEvent.click(inDialog().getByRole("button", { name: "Not yet" }));
  // Typed back to what it was, there is nothing left of it.
  fireEvent.click(row(/^Mills/).getByRole("button", { name: /^Change/ }));
  fireEvent.change(field(), { target: { value: "Mills" } });
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(row(/^Mills/).queryByText(/You typed changes here/)).toBeNull();
});

test("a name that is only spelled in another way is not offered for after the source", async () => {
  const misspelled = note("two", 0, 1, "Smyth, Barns, 48.", {
    group: "probable",
    left_over: "Smyth",
  });
  serve(sent(), found({ notes: [misspelled] }));
  await open("/import/footnotes", "Footnotes");
  const one = row(/^Footnote 1/);
  one.getByText(/The source spells this name “Smith”/);
  expect(one.queryByRole("button", { name: /^Add them after the source/ })).toBeNull();
  one.getByRole("button", { name: /^This is right/ });
});

test("signed out, it does not say that it is saving", async () => {
  serve(sent(), undefined, { "PUT /imports/7/answers": { status: 401, error: "not_signed_in" } });
  await open("/import/footnotes", "Footnotes");
  press(/^All 3 on this page/);
  await screen.findByRole("dialog");
  screen.getByText("Not saved yet");
  expect(screen.queryByText("Saving…")).toBeNull();
});

test("chapters that were put back can be taken out from where that is asked for", async () => {
  let isBack = true;
  const server = serve(sent(), undefined, {
    "POST /imports/7/take-out": () => {
      isBack = false;
      return { stayed: [] };
    },
  });
  const { "POST /imports/7/bring-in": bring } = server.routes;
  server.routes["POST /imports/7/bring-in"] = () =>
    isBack ? { status: 409, error: "put_back" } : (bring as () => object)();
  await open();
  press("Bring it in");
  fireEvent.click(inDialog().getByRole("button", { name: "Bring it in" }));
  fireEvent.click(await inDialog().findByRole("button", { name: "Take it out again" }));
  await inDialog().findByText(/It is out of the outline again/);
  fireEvent.click(inDialog().getByRole("button", { name: "Bring it in" }));
  await title("Your book is in the outline");
});

test("what stayed in the outline would be there twice, and it says so", async () => {
  serve(sent({ state: "brought_in" }), undefined, {
    "POST /imports/7/take-out": { stayed: [{ id: 1, title: "The first winter", in_trash: false }] },
  });
  await open("/import", "Your book is in the outline");
  press("Take it out again");
  press("Take it out");
  await title("What was found");
  press("Bring it in");
  inDialog().getByText(/would be in your outline twice/);
  inDialog().getByText("The first winter");
});

test("what stayed is known after the page was opened anew too", async () => {
  const stayed = [{ id: 1, title: "The first winter", in_trash: false }];
  const server = serve(sent({ stayed }), undefined, {
    "POST /imports/7/take-out": () => ({ stayed: [] }),
  });
  await open();
  press("Bring it in");
  inDialog().getByText(/would be in your outline twice/);
  inDialog().getByText("The first winter");
  // It can be brought in all the same.
  fireEvent.click(inDialog().getByRole("button", { name: "Bring it in" }));
  await title("Your book is in the outline");
  expect(server.count("POST /imports/7/bring-in")).toBe(1);
});

test("why a source is not left out is said", async () => {
  serve(sent(), undefined, {
    "PUT /imports/7/answers": (body) =>
      (body as { answers: unknown[] }).answers.length === 0
        ? { answers: [] }
        : { status: 422, error: "bad_answer" },
  });
  await open("/import/sources", "Sources");
  fireEvent.click(row(/^Weirs/).getByRole("button", { name: /^Leave it out/ }));
  await screen.findByText(
    /It was about the source “Weirs”, which cannot be left out while a footnote is confirmed for it\./,
  );
});
