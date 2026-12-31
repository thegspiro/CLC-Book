import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { App } from "../App";
import { forgetSearches } from "../find/searches";
import type { Found, Match, PieceFound } from "../find/types";
import { fakeServer, me } from "../testing";
import { sample } from "../writing/sample";

const site = { public_origin: "https://book.example.org" };
const FIND = "POST /outline/find";
const REPLACE = "POST /outline/replace";

beforeEach(forgetSearches);

const match = (number: number, more: Partial<Match> = {}): Match => ({
  ...{ number, where: "text", heading_id: "gathering000", heading: "The first gathering" },
  ...{ note_id: null, block: 2, start: 4, end: 8, before: "the ", words: "hall", after: " was" },
  ...{ becomes: null, tags: [], marks: [], ...more },
});
const inPiece = (id: number, title: string, matches: Match[], more: Partial<PieceFound> = {}) => ({
  ...{ id, kind: "chapter" as const, place: "body" as const, title, chapter: id - 10 },
  ...{ state: `s${id}`, count: matches.length, matches, ...more },
});
const found = (...pieces: PieceFound[]): Found => {
  const total = pieces.reduce((sum, { count }) => sum + count, 0);
  return { total, shown: total, pieces };
};
const none = found();
const some = found(
  inPiece(11, "A rented hall", [
    match(0, { where: "title", heading_id: null, heading: null, block: null }),
    match(1),
  ]),
  inPiece(12, "Breaking ground", [
    match(0, { where: "footnote", note_id: "note00000000", block: null }),
  ]),
);
/** As the server does it with new words. */
const withNew = (body: unknown): Found => {
  const words = (body as { new?: string }).new;
  if (words === undefined) return some;
  const put = (one: Match) => ({ ...one, becomes: words });
  return {
    ...some,
    pieces: some.pieces.map((piece) => ({ ...piece, matches: piece.matches.map(put) })),
  };
};

async function open(answer: Parameters<typeof fakeServer>[0][string] = withNew, who: object = me) {
  history.replaceState(null, "", "/find");
  const server = fakeServer({ "GET /me": who, "GET /outline": sample(), [FIND]: answer });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("searchbox");
  return server;
}
const type = (words: string) => {
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: words } });
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const rows = () => [...document.querySelectorAll("[data-place]")].map((row) => row.textContent);

test("the field has the focus, and nothing is asked before two letters", async () => {
  const server = await open();
  // The heading takes it first, and the field a moment after it is there.
  await waitFor(() => {
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));
  });
  type("h");
  expect(screen.getByText("Type one more letter to begin.")).toBeTruthy();
  await act(() => new Promise((resolve) => setTimeout(resolve, 350)));
  expect(server.count(FIND)).toBe(0);
});

test("each place is shown with its words, where it is, and a way to it", async () => {
  const server = await open();
  type("hall");
  await screen.findByText("3 places in 2 chapters");
  expect(server.bodies[FIND]).toEqual({ words: "hall", match_case: false, whole_words: false });
  expect(rows()).toEqual([
    "the hall wasIn the title",
    "the hall wasThe first gathering",
    "the hall wasThe first gathering · In a footnote",
  ]);
  expect(screen.getByRole("heading", { name: "1. A rented hall" })).toBeTruthy();
  const links = [...document.querySelectorAll("[data-place]")].map((a) => a.getAttribute("href"));
  expect(links).toEqual(["/write/11", "/write/11#gathering000", "/write/12#note00000000"]);
});

test("the title of a section is not taken for that of the chapter", async () => {
  await open(found(inPiece(11, "A rented hall", [match(0, { where: "title" })])));
  type("gathering");
  await screen.findByText("1 place in 1 chapter");
  expect(rows()).toEqual(["the hall wasIn the title of a section"]);
  expect(document.querySelector("[data-place]")?.getAttribute("href")).toBe(
    "/write/11#gathering000",
  );
});

test("only the last thing typed is asked, and the ticks ask again", async () => {
  const server = await open();
  type("ha");
  type("hal");
  type("hall");
  await screen.findByText("3 places in 2 chapters");
  expect(server.count(FIND)).toBe(1);
  fireEvent.click(screen.getByLabelText("Whole words only"));
  fireEvent.click(screen.getByLabelText("Match capitals"));
  await waitFor(() => {
    expect(server.bodies[FIND]).toEqual({ words: "hall", match_case: true, whole_words: true });
  });
});

test("nothing found says so, and with what was asked", async () => {
  await open(none);
  fireEvent.click(screen.getByLabelText("Whole words only"));
  type("zebra");
  expect(await screen.findByText("“zebra” is nowhere in the book as a whole word.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Replace these words" })).toBeNull();
});

test("a search that fails can be tried again", async () => {
  const server = await open({ error: "busy", status: 503 });
  type("hall");
  await screen.findByRole("alert");
  server.routes[FIND] = some;
  click("Try again");
  await screen.findByText("3 places in 2 chapters");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("too many places are not all shown, and cannot be replaced", async () => {
  await open({ ...some, total: 900 });
  type("the");
  await screen.findByText("900 places. These are the first 3.");
  expect(screen.queryByRole("button", { name: "Replace these words" })).toBeNull();
});

test("a contributor finds, but does not replace", async () => {
  await open(withNew, { ...me, role: "contributor" });
  type("hall");
  await screen.findByText("3 places in 2 chapters");
  expect(screen.queryByRole("button", { name: "Replace these words" })).toBeNull();
});

test("a reviewer has no such page", async () => {
  history.replaceState(null, "", "/find");
  fakeServer({ "GET /me": { ...me, role: "reviewer" }, "GET /outline": sample() });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 1 });
  expect(screen.queryByRole("searchbox")).toBeNull();
});

test("what is ticked is replaced after it was shown, and can be undone", async () => {
  const server = await open();
  type("hall");
  await screen.findByText("3 places in 2 chapters");
  click("Replace these words");
  await screen.findByRole("button", { name: "Take out of 3 places" });
  fireEvent.change(screen.getByLabelText("Replace with"), { target: { value: "room" } });
  // Until each place shows what it would be, nothing can be pressed.
  expect(screen.getByRole("button", { name: "Replace 3 places" }).ariaDisabled).toBe("true");
  await waitFor(() => {
    expect(document.querySelectorAll("ins")).toHaveLength(3);
  });
  const [, second] = screen.getAllByRole("checkbox", { name: "Replace here" });
  if (second === undefined) throw new Error("no tick");
  fireEvent.click(second);
  expect(document.querySelectorAll("ins")).toHaveLength(2);
  server.routes[REPLACE] = { ...sample(), can_undo: { id: 9, code: "replace" } };
  server.routes[FIND] = none;
  click("Replace 2 places");
  await screen.findByText("“hall” is now “room” in 2 places in 2 chapters.");
  expect(server.bodies[REPLACE]).toEqual({
    ...{ words: "hall", match_case: false, whole_words: false, new: "room" },
    pieces: [
      { piece_id: 11, state: "s11", numbers: [0] },
      { piece_id: 12, state: "s12", numbers: [0] },
    ],
  });
  await screen.findByText("“hall” is nowhere in the book.");
  server.routes["POST /outline/undo"] = sample();
  server.routes[FIND] = withNew;
  click("Undo");
  await screen.findByText("The words are back as they were.");
  expect(server.bodies["POST /outline/undo"]).toEqual({ step_id: 9 });
  await screen.findByText("3 places in 2 chapters");
});

test("tags and private marks that come off are counted before, as the places are ticked", async () => {
  await open(
    found(
      inPiece(11, "A rented hall", [
        match(0, { becomes: "room", tags: ["one"] }),
        match(1, { becomes: "room", tags: ["both", "more"], marks: ["mark"] }),
        match(2, { becomes: "room", tags: ["both"] }),
        match(3, { becomes: "room" }),
      ]),
    ),
  );
  type("hall");
  await screen.findByText("4 places in 1 chapter");
  expect(screen.queryByText(/tagged/)).toBeNull();
  click("Replace these words");
  await screen.findByText(
    "3 of these places are tagged for the index. The tags come off, because all the words they were on are replaced. If this only corrects the spelling, tag the places again afterward.",
  );
  screen.getByText("1 of these places has a private mark that comes off, with its note.");
  screen.getByText("Undo brings back what comes off.");
  const untick = (index: number) => {
    const box = screen.getAllByRole("checkbox", { name: "Replace here" })[index];
    if (box !== undefined) fireEvent.click(box);
  };
  // One of the two words of a tag stays, and so does the tag. The other tag there goes.
  untick(2);
  await screen.findByText(/^2 of these places are tagged/);
  untick(1);
  await screen.findByText(/^1 of these places is tagged for the index\. The tag comes off/);
  expect(screen.queryByText(/private mark/)).toBeNull();
  untick(0);
  expect(screen.queryByText(/tagged|Undo brings/)).toBeNull();
});

test("a whole chapter can be left as it is, and with none ticked nothing is sent", async () => {
  const server = await open(found(inPiece(11, "A rented hall", [match(0), match(1)])));
  type("hall");
  await screen.findByText("2 places in 1 chapter");
  click("Replace these words");
  await screen.findByRole("button", { name: "Take out of 2 places" });
  click(/^Leave all/);
  click("Take out of 0 places");
  expect(server.count(REPLACE)).toBe(0);
  click(/^Tick all/);
  expect(screen.getByRole("button", { name: "Take out of 2 places" })).toBeTruthy();
});

test("if the text was changed since, nothing is replaced and it looks again", async () => {
  const server = await open();
  type("hall");
  await screen.findByText("3 places in 2 chapters");
  click("Replace these words");
  await waitFor(() => {
    expect(
      screen.getByRole("button", { name: "Take out of 3 places" }).getAttribute("aria-disabled"),
    ).toBeNull();
  });
  server.routes[REPLACE] = { error: "changed_since", status: 409 };
  const before = server.count(FIND);
  click("Take out of 3 places");
  await screen.findByText(/^Nothing was replaced, because some of the text was changed/);
  await waitFor(() => {
    expect(server.count(FIND)).toBe(before + 1);
  });
});

test("the search and the place are there again after going to it", async () => {
  await open();
  type("hall");
  await screen.findByText("3 places in 2 chapters");
  const link = document.querySelectorAll<HTMLElement>("[data-place]")[1];
  if (link === undefined) throw new Error("no place");
  // The writing screen has tests of its own.
  link.addEventListener("click", (event) => {
    event.preventDefault();
  });
  fireEvent.click(link);
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  await waitFor(() => {
    expect(screen.queryByRole("searchbox")).toBeNull();
  });
  history.back();
  expect((await screen.findByRole<HTMLInputElement>("searchbox")).value).toBe("hall");
  await waitFor(() => {
    expect((document.activeElement as HTMLElement).dataset.place).toBe("11.s11.1");
  });
});

test("coming by a link begins a new search, with the last one there to type over", async () => {
  await open();
  type("hall");
  await screen.findByText("3 places in 2 chapters");
  const link = document.querySelector<HTMLElement>("[data-place]");
  if (link === null) throw new Error("no place");
  link.addEventListener("click", (event) => {
    event.preventDefault();
  });
  fireEvent.click(link);
  history.replaceState(null, "", "/outline");
  act(() => {
    dispatchEvent(new PopStateEvent("popstate"));
  });
  fireEvent.click(await screen.findByRole("link", { name: "Find in the book" }));
  const field = await screen.findByRole<HTMLInputElement>("searchbox");
  await screen.findByText("3 places in 2 chapters");
  expect(document.activeElement).toBe(field);
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, 4]);
});
