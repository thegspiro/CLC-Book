import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, expect, test } from "vitest";
import { App } from "../App";
import { fakeServer, me, setDeviceFinger, setWidth } from "../testing";
import { forgetDesks } from "../writing/saving";
import { sample } from "../writing/sample";
import type { PieceText } from "../writing/types";
import { unsaved } from "../writing/unsaved";

const site = { public_origin: "https://book.example.org" };

afterEach(() => {
  forgetDesks();
  unsaved.clear();
});

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const h = (level: number, text: string, id: string, more: object = {}) => ({
  type: "heading",
  attrs: { level, id: id.padEnd(12, "0"), status: "drafting", note: "", marks: [], ...more },
  content: [{ type: "text", text }],
});
const hall: PieceText = {
  ...{ id: 11, kind: "chapter", place: "body", number: 1, title: "A rented hall" },
  ...{ status: "drafting", note: "", words: 20, revision: 4, updated_at: "2026-03-01T09:00:00Z" },
  editing: null,
  text: {
    type: "doc",
    content: [
      p("Before anything else."),
      h(1, "The first gathering", "gathering", { status: "ready", note: "Ask Ruth" }),
      p("They met on a wet Sunday."),
      h(2, "The borrowed piano", "piano"),
      p("It was out of tune."),
      h(1, "Finding a home", "home"),
      p("In spring they moved."),
    ],
  },
};

function open(path = "/write/11", more: Record<string, never> | object = {}, who: object = me) {
  history.replaceState(null, "", path);
  let revision = hall.revision;
  const server = fakeServer({
    "GET /me": who,
    "GET /outline": sample(),
    "GET /pieces/11": hall,
    "POST /pieces/11/editing": { token: "t", piece: hall },
    "POST /pieces/11/editing/leave": null,
    "PUT /pieces/11/text": () => ({ revision: ++revision, words: 1, saved_at: hall.updated_at }),
    "POST /pieces/11/versions": { id: 1 },
    "POST /pieces/12/editing": {
      token: "u",
      piece: {
        ...hall,
        id: 12,
        number: 2,
        title: "Breaking ground",
        text: { type: "doc", content: [p("Dug.")] },
      },
    },
    "POST /pieces/12/editing/leave": null,
    ...more,
  });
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
const settle = (ms = 0) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

/** Puts the cursor before these words. */
async function goTo(words: string) {
  const { state, view } = await editor();
  let found = 0;
  state.doc.descendants((node, pos) => {
    const at = (node.text ?? "").indexOf(words);
    if (at !== -1) found = pos + at;
  });
  act(() => {
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, found)));
  });
  await settle(200);
}
async function type(words: string) {
  const { view } = await editor();
  act(() => {
    view.dispatch(view.state.tr.insertText(words));
  });
}

test("the page has the title, the text, the chapters, and what the cursor is in", async () => {
  open();
  expect((await text()).textContent).toContain("They met on a wet Sunday.");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: /^Title/ }).value).toBe(
    "A rented hall",
  );
  expect(document.title).toBe("A rented hall, CLC Book");
  expect(screen.getByText("All changes saved")).toBeTruthy();
  expect(details().getByRole("heading", { name: "A rented hall" })).toBeTruthy();
  await goTo("out of tune");
  expect(details().getByRole("heading", { name: "The borrowed piano" })).toBeTruthy();
  expect(details().getByText("8 words")).toBeTruthy();
  expect(
    chapters().getByRole("link", { name: "The borrowed piano" }).getAttribute("aria-current"),
  ).toBe("location");
});

test("buttons say what is on, and the arrows go along them", async () => {
  open();
  await goTo("The first gathering");
  const toolbar = within(await screen.findByRole("toolbar", { name: "Text" }));
  const pressed = () =>
    toolbar
      .getAllByRole("button", { pressed: true })
      .map((one) => one.getAttribute("aria-label") ?? one.textContent);
  expect(pressed()).toEqual(["Section"]);
  fireEvent.click(toolbar.getByRole("button", { name: "Topic" }));
  await settle();
  expect(pressed()).toEqual(["Topic"]);
  await goTo("In spring");
  for (const name of ["Bold", "Italic", "Bulleted list"])
    fireEvent.click(toolbar.getByRole("button", { name }));
  await settle();
  expect(pressed()).toEqual(["Bold", "Italic", "Bulleted list"]);
  fireEvent.click(toolbar.getByRole("button", { name: "Numbered list" }));
  await settle();
  expect(pressed()).toEqual(["Bold", "Italic", "Numbered list"]);
  fireEvent.click(toolbar.getByRole("button", { name: "Quote" }));
  await settle();
  expect(pressed()).toEqual(["Bold", "Italic", "Quote"]);

  const all = toolbar.getAllByRole("button");
  expect(all.filter((one) => one.tabIndex === 0)).toHaveLength(1);
  toolbar.getByRole("button", { name: "Bold" }).focus();
  const press = (key: string) =>
    fireEvent.keyDown(document.activeElement ?? document.body, { key });
  press("ArrowRight");
  expect(document.activeElement).toBe(toolbar.getByRole("button", { name: "Italic" }));
  press("ArrowLeft");
  press("ArrowLeft");
  expect(document.activeElement).toBe(all.at(-1));
  press("Home");
  expect(document.activeElement).toBe(all[0]);
  press("Escape");
  expect(document.activeElement).toBe(await text());
});

test("the chapter list follows the text, and jumps", async () => {
  open();
  await goTo("Finding a home");
  await type("Slowly ");
  await settle(200);
  const link = chapters().getByRole("link", { name: "Slowly Finding a home" });
  await goTo("Before");
  fireEvent.click(link);
  await settle(200);
  expect(details().getByRole("heading", { name: "Slowly Finding a home" })).toBeTruthy();
  expect(location.pathname).toBe("/write/11");
});

test("status and note of a section go into the text, and are saved with it", async () => {
  const server = open();
  await goTo("They met");
  expect(details().getByLabelText<HTMLTextAreaElement>("Note").value).toBe("Ask Ruth");
  fireEvent.change(details().getByLabelText("Status"), { target: { value: "done" } });
  fireEvent.change(details().getByLabelText("Note"), { target: { value: "Ask both" } });
  await waitFor(
    () => {
      expect(server.count("PUT /pieces/11/text")).toBe(1);
    },
    { timeout: 4000 },
  );
  const { text } = server.bodies["PUT /pieces/11/text"] as {
    text: { content: { attrs: object }[] };
  };
  expect(text.content[1]?.attrs).toMatchObject({ status: "done", note: "Ask both" });
  expect(server.count("PATCH /outline/items")).toBe(0);
});

test("the title is changed in place, by the outline and not by the text", async () => {
  const server = open("/write/11", { "PATCH /outline/items": sample() });
  await text();
  const title = screen.getByRole<HTMLTextAreaElement>("textbox", { name: /^Title/ });
  title.focus();
  fireEvent.change(title, { target: { value: "  A hall\nof our own " } });
  fireEvent.keyDown(title, { key: "Enter" });
  await settle();
  expect(server.bodies["PATCH /outline/items"]).toEqual({
    ...{ item: { piece_id: 11 }, title: "A hall of our own" },
  });
  expect(document.activeElement).toBe(await text());
  expect(server.count("PUT /pieces/11/text")).toBe(0);
  fireEvent.change(title, { target: { value: "x" } });
  fireEvent.keyDown(title, { key: "Escape" });
  expect(title.value).not.toBe("x");
});

test("each side is hidden and shown, and this device remembers it", async () => {
  open();
  await text();
  fireEvent.click(button("Hide chapters"));
  expect(screen.queryByRole("navigation", { name: "Chapters" })).toBeNull();
  expect(document.activeElement).toBe(button("Show chapters"));
  fireEvent.click(button("Hide details"));
  expect(screen.queryByRole("region", { name: "Details" })).toBeNull();
  expect(localStorage.getItem("clc.write.panels.a")).toBe('{"chapters":false,"details":false}');
  fireEvent.click(button("Show chapters"));
  expect(document.activeElement).toBe(button("Hide chapters"));
  expect(chapters().getByRole("link", { name: "Open outline" }).getAttribute("href")).toBe(
    "/outline",
  );
});

test("on a phone both are sheets", async () => {
  setWidth(24);
  setDeviceFinger(true);
  open();
  await text();
  expect(screen.queryByRole("navigation", { name: "Chapters" })).toBeNull();
  fireEvent.click(button("Chapters"));
  const sheet = within(screen.getByRole("dialog", { name: "Chapters" }));
  fireEvent.click(sheet.getByRole("link", { name: "Finding a home" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await settle(200);
  fireEvent.click(button("Details"));
  const about = within(screen.getByRole("dialog", { name: "This section" }));
  expect(about.getByRole("heading", { name: "Finding a home" })).toBeTruthy();
  fireEvent.click(about.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(button("Undo")).toBeTruthy();
});

test("text size in five steps, remembered on this device", async () => {
  open();
  await text();
  const size = () => document.documentElement.dataset.textSize;
  expect(size()).toBe("18");
  for (let step = 0; step < 6; step++) fireEvent.click(button("Larger text"));
  expect(size()).toBe("24");
  expect(button("Larger text").getAttribute("aria-disabled")).toBe("true");
  for (let step = 0; step < 6; step++) fireEvent.click(button("Smaller text"));
  expect(size()).toBe("16");
  expect(localStorage.getItem("clc.viewing.a")).toContain('"textSize":16');
});

test("the front page is the last piece used here, or the outline", async () => {
  open("/");
  await screen.findByRole("heading", { name: "Outline" });
  expect(location.pathname).toBe("/outline");
  fireEvent.click(await screen.findByRole("link", { name: "Finding a home" }));
  await text();
  await settle(200);
  expect(location.pathname).toBe("/write/11");
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  await screen.findByRole("heading", { name: "Viewing" });
  fireEvent.click(screen.getByRole("link", { name: "Write" }));
  await text();
  expect(location.pathname).toBe("/write/11");
});

test("a link leaves only when the words are saved", async () => {
  const server = open();
  await goTo("Before");
  await type("Long ");
  expect(screen.getByText("Not saved yet")).toBeTruthy();
  server.routes["PUT /pieces/11/text"] = { error: "unavailable", status: 503 };
  fireEvent.click(chapters().getByRole("link", { name: "2. Breaking ground" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Your last words are not saved" }),
  );
  expect(location.pathname).toBe("/write/11");
  fireEvent.click(dialog.getByRole("button", { name: "Stay here" }));
  server.routes["PUT /pieces/11/text"] = { revision: 5, words: 1, saved_at: "" };
  fireEvent.click(chapters().getByRole("link", { name: "2. Breaking ground" }));
  await waitFor(() => {
    expect(location.pathname).toBe("/write/12");
  });
  await waitFor(() => {
    expect(server.count("POST /pieces/11/editing/leave")).toBe(1);
  });
  expect((await text()).textContent).toBe("Dug.");
});

test("whoever leaves all the same finds the words again, and they are still sent", async () => {
  const server = open("/write/11", {
    "PUT /pieces/11/text": { error: "unavailable", status: 503 },
  });
  await goTo("Before");
  await type("Long ");
  fireEvent.click(chapters().getByRole("link", { name: "2. Breaking ground" }));
  fireEvent.click(await screen.findByRole("button", { name: "Go on" }));
  await waitFor(() => {
    expect(location.pathname).toBe("/write/12");
  });
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  await text();
  fireEvent.click(chapters().getByRole("link", { name: "1. A rented hall" }));
  await waitFor(() => {
    expect(location.pathname).toBe("/write/11");
  });
  expect((await text()).textContent).toContain("Long Before anything else.");
  expect(server.count("POST /pieces/11/editing")).toBe(1);
});

test("a piece that is open elsewhere is shown, and gone on with here when asked", async () => {
  let taken = false;
  open("/write/11", {
    "GET /pieces/11": {
      ...hall,
      editing: { device: "Safari on iPad", name: "Test Admin", mine: true, idle_seconds: 5 },
    },
    "POST /pieces/11/editing": (body: unknown) => {
      taken = (body as { take: boolean }).take;
      return taken ? { token: "t", piece: hall } : { error: "open_elsewhere", status: 409 };
    },
  });
  expect(await screen.findByText(/open on Safari on iPad/)).toBeTruthy();
  expect((await text()).getAttribute("contenteditable")).toBe("false");
  fireEvent.click(button("Continue here"));
  await waitFor(async () => {
    expect((await text()).getAttribute("contenteditable")).toBe("true");
  });
  expect(taken).toBe(true);
});

test("when it was changed elsewhere, typing ends, and the words are kept before the new text", async () => {
  const server = open("/write/11", {
    "PUT /pieces/11/text": { error: "changed_since", status: 409 },
  });
  await goTo("Before");
  await type("Long ");
  await waitFor(
    () => {
      expect(screen.getByRole("alert").textContent).toMatch(/changed/);
    },
    { timeout: 4000 },
  );
  expect((await text()).getAttribute("contenteditable")).toBe("false");
  fireEvent.click(button("Open it as it is now"));
  await waitFor(() => {
    expect(server.count("POST /pieces/11/editing")).toBe(2);
  });
  expect(server.bodies["POST /pieces/11/versions"]).toMatchObject({ reason: "unsent" });
  expect(JSON.stringify(server.bodies["POST /pieces/11/versions"])).toContain("Long Before");
});

test("a late answer does not take the focus from where the person is", async () => {
  let answer: (value: object) => void = () => undefined;
  open("/write/11", {
    "POST /pieces/11/editing": () => new Promise<object>((resolve) => (answer = resolve)),
  });
  const outline = await screen.findByRole("link", { name: "Open outline" });
  outline.focus();
  await act(async () => {
    answer({ token: "t", piece: hall });
    await Promise.resolve();
  });
  await text();
  expect(document.activeElement).toBe(outline);
});

test("a piece that is not there is said, and is not opened again by itself", async () => {
  localStorage.setItem("clc.write.last.a", '{"piece":99,"position":3}');
  open("/", { "POST /pieces/99/editing": { error: "not_found", status: 404 } });
  expect(await screen.findByRole("heading", { name: "This is no longer there" })).toBeTruthy();
  expect(localStorage.getItem("clc.write.last.a")).toBeNull();
  expect(
    within(screen.getByRole("main")).getByRole("link", { name: "Open the outline" }),
  ).toBeTruthy();
});
