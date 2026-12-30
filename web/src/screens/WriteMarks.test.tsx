/** The three views, and the private marks, on the writing screen. */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "../App";
import "../screens/Write"; // or it would be loaded while the clock of the tests stands still
import { fakeServer, me, setDeviceFinger, setWidth } from "../testing";
import { sample } from "../writing/sample";
import { block, heading, line, needed, words } from "../writing/sampleText";
import type { OutlineData, PieceText } from "../writing/types";
import { unsaved } from "../writing/unsaved";

vi.mock("@simplewebauthn/browser", () => ({ browserSupportsWebAuthn: () => true }));

/** Someone else each time, as the page keeps the marks it has read for whoever is signed in. */
let who = me;
let people = 0;
beforeEach(() => {
  who = { ...me, user_key: `a${++people}` };
  vi.useFakeTimers();
  vi.stubGlobal("jest", { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
});
afterEach(() => {
  vi.useRealTimers();
  unsaved.clear();
});

const mark = (type: string, id: string, note = "") => ({ type, attrs: { id, note } });
const withMark = (text: string, ...marks: object[]) => ({ type: "text", text, marks });
const never = () => new Promise<never>(() => undefined);
const p = (text: string) => line(words(text));
const hall: PieceText = {
  ...{ id: 11, kind: "chapter", place: "body", number: 1, title: "A rented hall" },
  ...{ status: "drafting", note: "", words: 20, revision: 4, updated_at: "2026-03-01T09:00:00Z" },
  editing: null,
  text: block(
    "doc",
    p("Before anything else."),
    heading(1, "The first gathering", "gathering"),
    line(withMark("They met on a wet Sunday.", mark("like", "like11111111"))),
    line(
      words("It was "),
      withMark("out of tune", mark("reEdit", "edit11111111", "Say who tuned it")),
      words("."),
    ),
    heading(1, "Finding a home", "home"),
    line(words("In spring they moved."), { type: "stop", attrs: { id: "stop11111111", note: "" } }),
  ),
};
const building: PieceText = {
  ...{ ...hall, id: 13, number: 3, title: "The new building", revision: 1 },
  text: block(
    "doc",
    heading(1, "The roof", "theroof"),
    line(
      withMark("It leaked.", mark("comeBack", "back22222222", "Look up the cost")),
      withMark(" Twice.", mark("reEdit", "edit22222222")),
    ),
  ),
};

const place = (kind: string, id: string, note: string, excerpt: string) => ({
  ...{ id, kind, note, excerpt, on: "words", heading_id: "theroof00000" },
});
const buildingMarks = {
  id: 13,
  revision: 1,
  marks: [
    place("comeBack", "back22222222", "Look up the cost", "It leaked."),
    place("reEdit", "edit22222222", "", " Twice."),
  ],
};
/** What the server says of the others. Of the open piece it is older than the page. */
const allMarks = {
  pieces: [
    ...[1, 12, 30].map((id) => ({ id, revision: 1, marks: [] })),
    { id: 11, revision: 4, marks: [place("like", "old111111111", "", "old")] },
    buildingMarks,
  ],
};

/** Likewise of where a source is needed. */
const claim = (id: string, note: string, excerpt: string) => ({
  ...{ id, note, excerpt, heading_id: null },
});
const allNotes = {
  pieces: [
    ...[1, 12, 30].map((id) => ({ id, revision: 1, cited: [], needed: [] })),
    { id: 11, revision: 4, cited: [], needed: [claim("old000000000", "", "Old.")] },
    { id: 13, revision: 1, cited: [], needed: [claim("bricks000000", "Ask Ruth", "All helped.")] },
  ],
};

/** The sample, where that chapter has a place to come back to. */
function book(): OutlineData {
  const outline = sample();
  const [, part] = outline.body;
  if (part?.kind !== "part" || part.chapters[0] === undefined) throw new Error("another sample");
  part.chapters[0].come_back = 1;
  return outline;
}

function open(more: Record<string, object | null | (() => object)> = {}) {
  history.replaceState(null, "", "/write/11");
  let revision = hall.revision;
  const server = fakeServer({
    "GET /me": who,
    "GET /outline": book(),
    "POST /pieces/11/editing": { token: "t", piece: hall },
    "POST /pieces/11/editing/leave": null,
    "PUT /pieces/11/text": () => ({ revision: ++revision, words: 1, saved_at: hall.updated_at }),
    "GET /outline/marks": allMarks,
    "GET /notes": allNotes,
    "POST /pieces/13/editing": { token: "u", piece: building },
    "POST /pieces/13/editing/leave": null,
    ...more,
  });
  const site = { public_origin: "https://book.example.org" };
  render(<App origin={site.public_origin} site={site} />);
  return server;
}
const text = () => screen.findByRole("textbox", { name: /^Text of/ });
const editor = async () => {
  const { editor } = (await text()) as HTMLElement & { editor: Editor };
  return editor;
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const chapters = () => within(screen.getByRole("navigation", { name: "Chapters" }));
const details = () => within(screen.getByRole("region", { name: "Details" }));
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const view = (name: string) => within(screen.getByRole("group", { name: "View" })).getByText(name);
const press = (key: string, more: object = {}, on: Element | null = document.activeElement) =>
  fireEvent.keyDown(on ?? document.body, { key, ...more });
const marksKey = (key: string) => press(key, { ctrlKey: true, altKey: true });

async function goTo(words: string) {
  const { state, view } = await editor();
  let found = 0;
  state.doc.descendants((node, pos) => {
    const at = (node.text ?? "").indexOf(words);
    if (at !== -1) found = pos + at;
  });
  act(() => {
    view.focus();
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, found)));
  });
  await settle(200);
}
const stored = async () => JSON.stringify((await editor()).getJSON());

test("three views, with one press or by the keyboard, and the device remembers which", async () => {
  open();
  const page = await text();
  await goTo("In spring");
  const { from } = (await editor()).state.selection;
  expect(view("Writing").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(view("Editing"));
  await settle();
  expect(view("Editing").getAttribute("aria-pressed")).toBe("true");
  expect(await text()).toBe(page); // the same editor, so with the same steps to undo
  expect((await editor()).state.selection.from).toBe(from);
  expect(localStorage.getItem(`clc.write.view.${who.user_key}`)).toBe('"editing"');
  marksKey("7");
  await settle();
  expect(view("Writing").getAttribute("aria-pressed")).toBe("true");
  marksKey("9");
  marksKey("0");
  await settle();
  expect(screen.queryByRole("group", { name: "View" })).toBeNull();
  // Focus is for now only.
  expect(localStorage.getItem(`clc.write.view.${who.user_key}`)).toBe('"editing"');
});

test("Focus leaves the page alone, and gives everything back as it was", async () => {
  open();
  await goTo("In spring");
  fireEvent.click(button("Hide details"));
  const { from } = (await editor()).state.selection;
  fireEvent.click(view("Focus"));
  await settle();
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(screen.queryByRole("toolbar")).toBeNull();
  expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  expect(screen.getByText("All changes saved")).toBeTruthy();
  expect(document.activeElement).toBe(await text());
  expect(screen.getByText(/^Focus\. Press Escape/)).toBeTruthy();
  press("Escape");
  await settle();
  expect(chapters().getByRole("link", { name: "Open outline" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Details" })).toBeNull();
  expect(button("Show details")).toBeTruthy();
  expect((await editor()).state.selection.from).toBe(from);
  fireEvent.click(view("Focus"));
  fireEvent.click(button("Leave focus"));
  await settle();
  expect(view("Writing").getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(await text());
});

test("in Focus what is wrong with saving is still said", async () => {
  open({ "PUT /pieces/11/text": { error: "unavailable", status: 503 } });
  await goTo("In spring");
  fireEvent.click(view("Focus"));
  const { view: page } = await editor();
  act(() => {
    page.dispatch(page.state.tr.insertText("x"));
  });
  await settle(3000);
  expect(screen.getByText("Not saved yet: the server is not ready")).toBeTruthy();
});

test("Stop here in Focus opens a note, which Escape closes before it leaves Focus", async () => {
  const server = open();
  await goTo("Before anything");
  fireEvent.click(view("Focus"));
  await settle();
  fireEvent.click(button("Stop here"));
  const field = () => screen.queryByRole("textbox", { name: "What is left to do" });
  expect(document.activeElement).toBe(field());
  fireEvent.change(field() as HTMLElement, { target: { value: "Begin with the rain" } });
  press("Escape");
  await settle();
  expect(field()).toBeNull();
  expect(document.activeElement).toBe(await text());
  expect(button("Leave focus")).toBeTruthy();
  await waitFor(
    () => {
      expect(server.count("PUT /pieces/11/text")).toBe(1);
    },
    { timeout: 4000 },
  );
  expect(JSON.stringify(server.bodies["PUT /pieces/11/text"])).toContain("Begin with the rain");
});

test("in Focus Escape is for a title that is being changed first, and then for Focus", async () => {
  open();
  await text();
  fireEvent.click(view("Focus"));
  await settle();
  const title = screen.getByRole<HTMLTextAreaElement>("textbox", { name: /^Title/ });
  title.focus();
  fireEvent.change(title, { target: { value: "A hired hall" } });
  press("Escape");
  await settle();
  expect(title.value).toBe("A rented hall");
  expect(button("Leave focus")).toBeTruthy();
  press("Escape");
  await settle();
  expect(screen.queryByRole("button", { name: "Leave focus" })).toBeNull();
});

test("Stop here opens its note in the panel, and Finished takes it away", async () => {
  open();
  await goTo("Before anything");
  fireEvent.click(button("Stop here"));
  expect(details().getByRole("heading", { name: "Come back here" })).toBeTruthy();
  const field = details().getByRole("textbox", { name: "What is left to do" });
  expect(document.activeElement).toBe(field);
  expect(
    details().getByText(/Reviewers and guests do not see this, and it never prints/),
  ).toBeTruthy();
  fireEvent.change(field, { target: { value: "Begin with the rain" } });
  await settle(200);
  // Told of under the chapters at once.
  expect(chapters().getByRole("link", { name: /Begin with the rain/ })).toBeTruthy();
  fireEvent.click(details().getByRole("button", { name: "Finished" }));
  await settle(200);
  expect(await stored()).not.toContain("Begin with the rain");
  expect(document.activeElement).toBe(await text());
  expect(details().getByRole("heading", { name: "A rented hall" })).toBeTruthy();
});

test("a view shows the marks that are for it, and its panel too", async () => {
  open();
  await goTo("out of tune");
  expect(details().getByRole("heading", { name: "The first gathering" })).toBeTruthy();
  fireEvent.click(view("Editing"));
  await settle();
  expect(details().getByRole("heading", { name: "Re-edit" })).toBeTruthy();
  expect(details().getByText("Written, but needs another pass")).toBeTruthy();
  expect(screen.getByText("Re-edit. Say who tuned it")).toBeTruthy(); // said aloud
  const bar = within(screen.getByRole("toolbar", { name: "Marks" }));
  expect(bar.getByRole("button", { name: "Re-edit" }).getAttribute("aria-pressed")).toBe("true");
  const field = details().getByRole("textbox", { name: "Note to yourself" });
  fireEvent.change(field, { target: { value: "Too quick" } });
  expect(await stored()).toContain("Too quick");
  fireEvent.click(details().getByRole("button", { name: "Remove mark" }));
  await settle(200);
  expect(await stored()).not.toContain("edit11111111");
  // With nothing selected, for the paragraph.
  fireEvent.click(bar.getByRole("button", { name: "Come back" }));
  await settle(200);
  expect(details().getByRole("heading", { name: "Come back" })).toBeTruthy();
  marksKey("3");
  await settle(200);
  // Two at one place: each with its own note.
  expect(details().getAllByRole("textbox")).toHaveLength(2);
  marksKey("5");
  await settle(200);
  expect(details().getByRole("heading", { name: "I like this" })).toBeTruthy();
});

test("in Writing the keys for marks that cannot be seen there do nothing", async () => {
  open();
  await goTo("In spring");
  const before = await stored();
  marksKey("3");
  marksKey("4");
  expect(await stored()).toBe(before);
  marksKey("6");
  expect(await stored()).not.toBe(before);
});

test("the section of a stop is named, and a marked section is said at its title", async () => {
  open();
  await goTo("In spring");
  fireEvent.click(chapters().getByRole("link", { name: /Finding a home.*In spring/ }));
  await settle(200);
  expect(details().getByRole("heading", { name: "Come back here" })).toBeTruthy();
  expect(details().getByRole("heading", { name: "Finding a home" })).toBeTruthy();
  await goTo("The first gathering");
  fireEvent.click(details().getByRole("button", { name: "Come back" }));
  const field = details().getByRole("textbox", { name: "Come back: what is left to do" });
  fireEvent.change(field, { target: { value: "Ask her" } });
  await goTo("They met");
  expect(screen.queryByText(/^Come back: the whole section/)).toBeNull();
  await goTo("The first gathering");
  expect(screen.getByText("Come back: the whole section. Ask her")).toBeTruthy();
});

test("a chapter that was left is not asked for twice", async () => {
  const server = open();
  await goTo("Before");
  await settle(200);
  const { view: page } = await editor();
  act(() => {
    page.dispatch(page.state.tr.insertText("x"));
  });
  const list = within(chapters().getByRole("region", { name: "Come back to" }));
  server.routes["GET /outline/marks"] = {
    pieces: allMarks.pieces.map((one) => (one.id === 11 ? { ...one, revision: 5 } : one)),
  };
  const now = book();
  const [, part] = now.body;
  if (part?.kind === "part" && part.chapters[0]) part.chapters[0].revision = 1;
  fireEvent.click(list.getByRole("link", { name: /The roof/ }));
  await settle(3000);
  await waitFor(() => {
    expect(location.pathname).toBe("/write/13");
  });
  await settle(3000);
  expect(server.count("PUT /pieces/11/text")).toBe(1);
  expect(server.count("GET /outline/marks")).toBeLessThanOrEqual(2);
});

test("a link that still waits does not leave from under a new note", async () => {
  const server = open({ "PUT /pieces/11/text": never });
  await goTo("Before anything");
  const { view: page } = await editor();
  act(() => {
    page.dispatch(page.state.tr.insertText("x"));
  });
  fireEvent.click(chapters().getByRole("link", { name: "2. Breaking ground" }));
  await settle(500);
  fireEvent.click(button("Stop here"));
  await settle(5000);
  expect(server.count("PUT /pieces/11/text")).toBe(1);
  expect(location.pathname).toBe("/write/11");
  expect(document.activeElement).toBe(
    details().getByRole("textbox", { name: "What is left to do" }),
  );
});

test("a whole section is marked from its panel", async () => {
  open();
  await goTo("In spring");
  const group = () => within(details().getByRole("group", { name: "Mark the whole section" }));
  expect(group().getAllByRole("button")).toHaveLength(1); // as only this kind is seen here
  fireEvent.click(view("Editing"));
  await goTo("Finding a home");
  fireEvent.click(group().getByRole("button", { name: "Re-edit" }));
  await settle(200);
  expect(group().getByRole("button", { name: "Re-edit" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  const field = details().getByRole("textbox", { name: "Re-edit: note to yourself" });
  fireEvent.change(field, { target: { value: "Shorter" } });
  expect(await stored()).toContain('"kind":"reEdit"');
  expect(await stored()).toContain("Shorter");
  fireEvent.click(group().getByRole("button", { name: "Re-edit" }));
  await settle(200);
  expect(await stored()).not.toContain('"kind":"reEdit"');
});

test("what was finished in a chapter is not listed once that chapter was left", async () => {
  const server = open({ "PUT /pieces/13/text": { revision: 2, words: 3, saved_at: "" } });
  await goTo("Before");
  await settle(200);
  const list = () => within(chapters().getByRole("region", { name: "Come back to" }));
  fireEvent.click(await list().findByRole("link", { name: /The roof/ }));
  await waitFor(() => {
    expect(location.pathname).toBe("/write/13");
  });
  await settle(200);
  fireEvent.click(details().getByRole("button", { name: "Finished" }));
  await settle(3000);
  expect(server.count("PUT /pieces/13/text")).toBe(1);
  const now = sample(); // with nothing to come back to
  const [, part] = now.body;
  if (part?.kind === "part" && part.chapters[0]) part.chapters[0].revision = 2;
  server.routes["GET /outline"] = now;
  fireEvent.click(chapters().getByRole("link", { name: /A rented hall/ }));
  await waitFor(() => {
    expect(location.pathname).toBe("/write/11");
  });
  await settle(3000);
  expect(
    list()
      .getAllByRole("link")
      .map((one) => one.textContent),
  ).toEqual(["Finding a homeIn spring they moved."]);
});

test("what to come back to is listed across the book, and leads there", async () => {
  const server = open();
  await goTo("Before");
  await settle(200);
  const list = within(chapters().getByRole("region", { name: "Come back to" }));
  await waitFor(() => {
    expect(list.getAllByRole("link").map((one) => one.textContent)).toEqual([
      "Finding a homeIn spring they moved.",
      "The roofLook up the costIn 3. The new building",
    ]);
  });
  // No other text is read for it.
  expect(server.calls.filter((call) => /^GET .pieces/.test(call))).toEqual([]);
  expect(server.count("GET /outline/marks")).toBe(1);
  fireEvent.click(list.getByRole("link", { name: /Finding a home/ }));
  await settle(200);
  expect(details().getByRole("heading", { name: "Come back here" })).toBeTruthy();
  fireEvent.click(list.getByRole("link", { name: /The roof/ }));
  await settle(2000);
  await waitFor(() => {
    expect(location.pathname).toBe("/write/13");
  });
  await settle(200);
  expect(details().getByRole("heading", { name: "Come back" })).toBeTruthy();
  expect(
    details().getByRole<HTMLTextAreaElement>("textbox", { name: "What is left to do" }).value,
  ).toBe("Look up the cost");
});

test("in Editing each kind is counted across the book, and opens into its places", async () => {
  open();
  await text();
  fireEvent.click(view("Editing"));
  await settle(200);
  const list = within(chapters().getByRole("region", { name: "Your marks" }));
  await waitFor(() => {
    expect(list.getAllByRole("button").map((one) => one.textContent)).toEqual([
      ...["Re-edit2", "Come back to2", "I like this1", "Source needed1", "Suggested changes0"],
    ]);
  });
  fireEvent.click(list.getByRole("button", { name: /Re-edit/ }));
  expect(list.getAllByRole("link")).toHaveLength(2);
  await goTo("In spring");
  marksKey("4");
  await settle(200);
  expect(list.getByRole("button", { name: /Re-edit/ }).textContent).toBe("Re-edit3");
});

test("a mark that is in two chapters is where the cursor is only in this one", async () => {
  const twice = place("like", "like11111111", "", "They met");
  open({ "GET /outline/marks": { pieces: [{ id: 13, revision: 1, marks: [twice] }] } });
  await text();
  fireEvent.click(view("Editing"));
  await goTo("on a wet Sunday");
  const list = within(chapters().getByRole("region", { name: "Your marks" }));
  fireEvent.click(list.getByRole("button", { name: /I like this/ }));
  await waitFor(() => {
    expect(list.getAllByRole("link")).toHaveLength(2);
  });
  const links = list.getAllByRole("link");
  expect(links.map((one) => one.getAttribute("href"))).toEqual([
    ...["/write/11#like11111111", "/write/13#like11111111"],
  ]);
  expect(links.map((one) => one.getAttribute("aria-current"))).toEqual(["location", null]);
});

test("marks that cannot be read are said, and asked for again", async () => {
  const server = open({ "GET /outline/marks": { error: "unavailable", status: 503 } });
  await text();
  await settle(200);
  const list = within(chapters().getByRole("region", { name: "Come back to" }));
  expect(list.getByText(/could not be read/)).toBeTruthy();
  server.routes["GET /outline/marks"] = allMarks;
  fireEvent.click(list.getByRole("button", { name: "Try again" }));
  await settle(200);
  expect(list.getByRole("link", { name: /Look up the cost/ })).toBeTruthy();
});

test("a chapter that is gone when the marks are read is not looked up without end", async () => {
  open({ "GET /outline/marks": { pieces: allMarks.pieces.filter(({ id }) => id !== 13) } });
  await text();
  await settle(200);
  const list = () => within(chapters().getByRole("region", { name: "Come back to" }));
  await waitFor(() => {
    expect(list().queryByText(/Looking up/)).toBeNull();
  });
  expect(list().getAllByRole("link")).toHaveLength(1);
  fireEvent.click(view("Editing"));
  await settle(200);
  const marks = within(chapters().getByRole("region", { name: "Your marks" }));
  expect(marks.getAllByRole("button").map((one) => one.textContent)).toEqual([
    ...["Re-edit1", "Come back to1", "I like this1", "Source needed1", "Suggested changes0"],
  ]);
});

test("notes that stayed in another browser are told of", async () => {
  open();
  await goTo("In spring");
  const { view: page } = await editor();
  const own = '<span data-mark="like" data-id="else11111111" data-noted="">fine</span>';
  act(() => void page.pasteHTML(`<p data-pm-slice="1 1 []">${own}</p>`));
  await settle(200);
  const words = "The private notes stayed in the browser where you cut or copied this.";
  expect(screen.getByText(words)).toBeTruthy();
  fireEvent.click(button("Close"));
  expect(screen.queryByText(words)).toBeNull();
  expect(await stored()).toContain("else11111111");
});

test("on a phone: a note over the page, and all three views in reach", async () => {
  setWidth(24);
  setDeviceFinger(true);
  open();
  await goTo("Before anything");
  fireEvent.click(button("Stop here"));
  const strip = within(screen.getByRole("region", { name: "Come back here" }));
  const field = strip.getByRole("textbox", { name: "What is left to do" });
  expect(document.activeElement).toBe(field);
  fireEvent.click(strip.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("region", { name: "Come back here" })).toBeNull();
  // The mark is there without a note too.
  expect((await stored()).match(/"stop"/g)).toHaveLength(2);
  fireEvent.click(view("Editing"));
  await settle();
  expect(screen.getByRole("toolbar", { name: "Marks" })).toBeTruthy();
  // The words of a mark lead to its note.
  const label = (await text()).querySelector(".mark-label-reEdit");
  fireEvent.click(label as Element);
  await settle();
  expect(
    within(screen.getByRole("region", { name: "Re-edit" })).getByRole("button", {
      name: "Remove mark",
    }),
  ).toBeTruthy();
});

test("choosing the style that a paragraph has already changes nothing", async () => {
  open();
  const { state } = await editor();
  const before = state.doc.toJSON() as object;
  const choose = async (now: string, name: string) => {
    fireEvent.click(button(`Style: ${now}`));
    fireEvent.click(screen.getByRole("menuitemradio", { name }));
    await settle();
  };
  await goTo("The first gathering");
  await choose("Section", "Section");
  expect((await editor()).getJSON()).toEqual(before);
  await goTo("In spring");
  let last = "Body";
  for (const name of ["Quote", "Bulleted list", "Numbered list", "Topic"]) {
    await choose(last, name);
    const once = (await editor()).getJSON();
    await choose(name, name);
    expect((await editor()).getJSON()).toEqual(once);
    last = name;
  }
  await choose("Topic", "Body");
  expect((await editor()).getJSON().content.at(-1)?.type).toBe("paragraph");
});

test("the keys are listed where the styles are", async () => {
  open();
  await text();
  fireEvent.click(button(/^Style/));
  fireEvent.click(screen.getByRole("menuitem", { name: "Keyboard shortcuts" }));
  const list = within(screen.getByRole("dialog", { name: "Keyboard shortcuts" }));
  for (const name of ["Bold", "Section", "Stop here", "Re-edit, in Editing", "Focus, and back"])
    expect(list.getByText(name)).toBeTruthy();
});

test("someone who can only read cannot mark", async () => {
  open({
    "POST /pieces/11/editing": { error: "open_elsewhere", status: 409 },
    "GET /pieces/11": {
      ...hall,
      editing: { device: "Chrome on Windows", name: null, mine: true, idle_seconds: 3 },
    },
  });
  await text();
  await settle();
  const before = await stored();
  fireEvent.click(button("Stop here"));
  await goTo("In spring");
  marksKey("6");
  expect(await stored()).toBe(before);
  expect(details().getByRole("button", { name: "Come back" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
});

describe("claims that need a source", () => {
  const claiming = {
    ...hall,
    text: block("doc", line(words("It was cold. Nobody came."), needed("cold"), words(" So."))),
  };
  const list = () => within(chapters().getByRole("region", { name: "Your marks" }));
  const row = () => list().findByRole("button", { name: /^Source needed/ });

  test("Editing counts them beside the marks, those of the open text as they are now", async () => {
    const server = open({ "POST /pieces/11/editing": { token: "t", piece: claiming } });
    await text();
    await settle(200);
    // Writing does not show them, and does not ask.
    expect(chapters().queryByRole("button", { name: /^Source needed/ })).toBeNull();
    expect(server.count("GET /notes")).toBe(0);
    fireEvent.click(view("Editing"));
    await settle(200);
    expect((await row()).textContent).toBe("Source needed2");
    fireEvent.click(await row());
    const links = () => list().getAllByRole("link");
    expect(links().map((one) => [one.textContent, one.getAttribute("href")])).toEqual([
      ["1. A rented hallNobody came.", "/write/11#cold00000000"],
      ["3. The new buildingAsk Ruth", "/write/13#bricks000000"],
    ]);
    const { state, view: page } = await editor();
    let at = 0;
    state.doc.descendants((node, pos) => {
      if (node.type.name === "sourceNeeded") at = pos;
    });
    act(() => {
      page.dispatch(state.tr.delete(at, at + 1));
    });
    await settle(300);
    expect((await row()).textContent).toBe("Source needed1");
    expect(server.count("GET /notes")).toBe(1);
  });

  test("of a text that is open elsewhere the server tells", async () => {
    const { editing, ...rest } = { ...claiming, editing: null };
    open({
      "POST /pieces/11/editing": { error: "open_elsewhere", status: 409 },
      "GET /pieces/11": { ...rest, editing },
      "GET /notes": {
        pieces: allNotes.pieces.map((one) =>
          one.id === 11 ? { ...one, needed: [claim("cold00000000", "", "Nobody came.")] } : one,
        ),
      },
    });
    await text();
    fireEvent.click(view("Editing"));
    await settle(200);
    expect((await row()).textContent).toBe("Source needed2");
  });

  test("if only they cannot be read, the marks are there all the same", async () => {
    const server = open({ "GET /notes": { error: "unavailable", status: 503 } });
    await text();
    fireEvent.click(view("Editing"));
    await settle(200);
    expect(list().getByText(/could not be read/)).toBeTruthy();
    fireEvent.click(list().getByRole("button", { name: /^Re-edit/ }));
    expect(list().getAllByRole("link")).toHaveLength(2);
    server.routes["GET /notes"] = allNotes;
    fireEvent.click(list().getByRole("button", { name: "Try again" }));
    await settle(200);
    expect((await row()).textContent).toBe("Source needed1");
  });
});
