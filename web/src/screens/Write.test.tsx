import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../App";
import "../screens/Write"; // or it would be loaded while the clock of the tests stands still
import { fakeServer, kept, me, setDeviceFinger, setWidth } from "../testing";
import { browser } from "../writing/browser";
import { lastPlace } from "../writing/lastPlace";
import { piece, sample } from "../writing/sample";
import type { PieceText } from "../writing/types";
import { changed } from "../writing/tree";
import { unsaved } from "../writing/unsaved";

const passkey = vi.hoisted(() => ({
  startRegistration: vi.fn(),
  startAuthentication: vi.fn(),
  browserSupportsWebAuthn: vi.fn(() => true),
}));
vi.mock("@simplewebauthn/browser", () => passkey);

const site = { public_origin: "https://book.example.org" };

// Time goes by only while a test waits for something, and then fast.
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("jest", { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
});
afterEach(() => {
  vi.useRealTimers();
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
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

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

test("the lists stay as they are while something in them is pressed, or the press would go astray", async () => {
  open();
  await goTo("Before anything");
  const { view } = await editor();
  let at = 0;
  view.state.doc.descendants((node, pos) => {
    if (node.attrs.id === "piano0000000") at = pos;
  });
  act(() => {
    view.dispatch(view.state.tr.delete(at, at + (view.state.doc.nodeAt(at)?.nodeSize ?? 0)));
  });
  const piano = () => chapters().queryByRole("link", { name: "The borrowed piano" });
  const link = chapters().getByRole("link", { name: /Breaking ground/ });
  fireEvent.pointerDown(link);
  await settle(1_000);
  expect(piano()).not.toBeNull(); // so the link is still where it was
  fireEvent.pointerUp(link);
  await settle(50); // the click comes a moment after it on a screen that is touched
  expect(piano()).not.toBeNull();
  await settle(150);
  expect(piano()).toBeNull();
});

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

test("buttons and the style say what is on, and the arrows go along them", async () => {
  open();
  await goTo("The first gathering");
  const toolbar = within(await screen.findByRole("toolbar", { name: "Text" }));
  const style = () => toolbar.getByRole("button", { name: /^Style/ });
  const choose = async (name: string) => {
    fireEvent.click(style());
    fireEvent.click(toolbar.getByRole("menuitemradio", { name }));
    await settle();
    expect(document.activeElement).toBe(await text());
  };
  const on = () => [
    ...toolbar
      .queryAllByRole("button", { pressed: true })
      .map((one) => one.getAttribute("aria-label")),
    style().getAttribute("aria-label"),
  ];
  expect(on()).toEqual(["Style: Section"]);
  fireEvent.click(style());
  expect(toolbar.getByRole("menuitemradio", { name: "Section" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  fireEvent.click(style());
  await choose("Topic");
  expect(on()).toEqual(["Style: Topic"]);
  await goTo("In spring");
  for (const name of ["Bold", "Italic"]) fireEvent.click(toolbar.getByRole("button", { name }));
  await choose("Bulleted list");
  expect(on()).toEqual(["Bold", "Italic", "Style: Bulleted list"]);
  await choose("Numbered list");
  expect(on()).toEqual(["Bold", "Italic", "Style: Numbered list"]);
  await choose("Quote");
  expect(on()).toEqual(["Bold", "Italic", "Style: Quote"]);
  await choose("Body");
  expect(on()).toEqual(["Bold", "Italic", "Style: Body"]);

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
  const areas = {
    ...{ Sources: "/sources", "People and places": "/people" },
    ...{ Export: "/export", Settings: "/settings" },
  };
  for (const [name, href] of Object.entries(areas))
    expect(sheet.getByRole("link", { name }).getAttribute("href")).toBe(href);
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

test("a link saves first, and the piece is let go of", async () => {
  const server = open();
  await goTo("Before");
  await type("Long ");
  expect(screen.getByText("Not saved yet")).toBeTruthy();
  fireEvent.click(chapters().getByRole("link", { name: "2. Breaking ground" }));
  await waitFor(() => {
    expect(location.pathname).toBe("/write/12");
  });
  await waitFor(() => {
    expect(server.count("POST /pieces/11/editing/leave")).toBe(1);
  });
  expect(server.count("PUT /pieces/11/text")).toBe(1);
  expect((await text()).textContent).toBe("Dug.");
});

const unavailable = { error: "unavailable", status: 503 };
const closing = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

test("with no connection a link leaves too, says what waits, and finds the words again", async () => {
  const server = open("/write/11", { "PUT /pieces/11/text": unavailable });
  await goTo("Before");
  await type("Long ");
  fireEvent.click(chapters().getByRole("link", { name: "2. Breaking ground" }));
  await waitFor(() => {
    expect(location.pathname).toBe("/write/12");
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(closing()).toBe(false); // they are kept, so there is nothing to warn about
  await text();
  expect(await screen.findByText(/“A rented hall” have not been sent yet/)).toBeTruthy();
  fireEvent.click(chapters().getByRole("link", { name: "1. A rented hall" }));
  await waitFor(() => {
    expect(location.pathname).toBe("/write/11");
  });
  expect((await text()).textContent).toContain("Long Before anything else.");
  expect(server.count("POST /pieces/11/editing")).toBe(1);
});

/** As in a browser that lets a page keep nothing. */
function keepNothing() {
  browser.drafts = () => {
    const fail = () => Promise.reject(new Error("none"));
    const of = () => Promise.resolve({ drafts: [], isAll: false });
    return { put: fail, putNow: () => false, remove: fail, replace: fail, of };
  };
}

test("where nothing can be kept, that is said, and leaving asks", async () => {
  keepNothing();
  const server = open("/write/11", { "PUT /pieces/11/text": unavailable });
  await goTo("Before");
  expect(screen.getByRole("alert").textContent).toMatch(/cannot keep your words/);
  expect(closing()).toBe(false);
  await type("Long ");
  expect(closing()).toBe(true);
  fireEvent.click(chapters().getByRole("link", { name: "2. Breaking ground" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "Your last words are not saved" }, { timeout: 3000 }),
  );
  expect(location.pathname).toBe("/write/11");
  fireEvent.click(dialog.getByRole("button", { name: "Stay here" }));
  server.routes["PUT /pieces/11/text"] = { revision: 5, words: 1, saved_at: "" };
  fireEvent.click(chapters().getByRole("link", { name: "2. Breaking ground" }));
  await waitFor(() => {
    expect(location.pathname).toBe("/write/12");
  });
});

test("signing out with unsent words asks, and says that they are kept", async () => {
  const server = open("/write/11", {
    "PUT /pieces/11/text": unavailable,
    "POST /auth/sign-out": null,
  });
  await goTo("Before");
  await type("Long ");
  fireEvent.click(button("Sign out"));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText(/sent the next time you sign in here/)).toBeTruthy();
  expect(server.count("POST /auth/sign-out")).toBe(0);
  fireEvent.click(dialog.getByRole("button", { name: "Sign out" }));
  await screen.findByRole("heading", { name: "Sign in" });
  expect(JSON.stringify([...kept.all.values()])).toContain("Long Before");
});

const never = () => new Promise<never>(() => undefined);

test("with no answer to a save a link leaves in a moment, but not from under someone who types", async () => {
  open("/write/11", { "PUT /pieces/11/text": never });
  await goTo("Before");
  await type("Long ");
  const link = () => chapters().getByRole("link", { name: "2. Breaking ground" });
  fireEvent.click(link());
  await settle(500);
  fireEvent.keyDown(await text(), { key: "a" });
  await settle(10_000);
  expect(location.pathname).toBe("/write/11");
  fireEvent.click(link());
  await settle(500);
  fireEvent.pointerDown(await text());
  await settle(10_000);
  expect(location.pathname).toBe("/write/11");
  fireEvent.click(link());
  await settle(2_000);
  expect(location.pathname).toBe("/write/12");
});

test("nor from under someone who writes a planning note beside the text", async () => {
  open("/write/11", { "PUT /pieces/11/text": never });
  await goTo("They met");
  await type("Long ");
  const link = () => chapters().getByRole("link", { name: "2. Breaking ground" });
  fireEvent.click(link());
  await settle(500);
  const field = details().getByLabelText("Note");
  fireEvent.keyDown(field, { key: "a" });
  await settle(10_000);
  expect(location.pathname).toBe("/write/11");
  // A keyboard on the screen may tell only of the words.
  fireEvent.click(link());
  await settle(500);
  fireEvent.input(field, { target: { value: "Ask Ruth a" } });
  await settle(10_000);
  expect(location.pathname).toBe("/write/11");
});

test("nor from under a note in the sheet of a phone", async () => {
  setWidth(24);
  open("/write/11", { "PUT /pieces/11/text": never });
  await goTo("They met");
  await type("Long ");
  fireEvent.click(button("Chapters"));
  fireEvent.click(chapters().getByRole("link", { name: "2. Breaking ground" }));
  await settle(200);
  fireEvent.click(button("Details"));
  const sheet = within(screen.getByRole("dialog"));
  fireEvent.keyDown(sheet.getByLabelText("Note"), { key: "a" });
  await settle(10_000);
  expect(location.pathname).toBe("/write/11");
});

/** Presses a chapter that opens when it is told to. */
async function pressSlow(server: ReturnType<typeof open>, link = "2. Breaking ground") {
  let answer: (it: object) => void = () => undefined;
  const route = "POST /pieces/12/editing";
  const opened = server.routes[route] as object;
  server.routes[route] = () => new Promise((done) => (answer = done));
  fireEvent.click(chapters().getByRole("link", { name: link }));
  await waitFor(() => {
    expect(location.pathname).toBe("/write/12");
  });
  return async (how: object = opened) => {
    answer(how);
    await settle(300);
  };
}
function strike(words: string) {
  for (const one of words)
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: one === "\n" ? "Enter" : one,
    });
}
const paragraphs = async () =>
  (await editor()).state.doc.content.content.map((node) => node.textContent);

test("what is typed while a chapter opens is in it, in order, and is one step back", async () => {
  const server = open();
  await goTo("Before");
  const answer = await pressSlow(server);
  strike("Now a line\nand ");
  await answer();
  expect(document.activeElement).toBe(await text());
  expect(await paragraphs()).toEqual(["Now a line", "and Dug."]);
  const { state } = await editor();
  expect(state.selection.$from.parentOffset).toBe(4);
  await type("more ");
  await settle(5_000);
  expect(JSON.stringify(server.bodies["PUT /pieces/12/text"])).toContain("and more Dug.");
  const made = await editor();
  act(() => void made.commands.undo());
  expect(await paragraphs()).toEqual(["Now a line", "and Dug."]);
  act(() => void made.commands.undo());
  expect(await paragraphs()).toEqual(["Dug."]);
});

test("a chapter that opens leaves the focus in a field someone went to", async () => {
  const server = open();
  await goTo("Before");
  const answer = await pressSlow(server);
  strike("ab");
  const field = document.body.appendChild(document.createElement("input"));
  field.focus();
  strike("cd");
  await answer();
  expect(document.activeElement).toBe(field);
  expect(await paragraphs()).toEqual(["abDug."]);
  field.remove();
});

test("what is typed for a chapter that is open elsewhere can be copied, or goes on in it", async () => {
  const server = open();
  await goTo("Before");
  const { piece } = server.routes["POST /pieces/12/editing"] as { piece: PieceText };
  server.routes["GET /pieces/12"] = {
    ...piece,
    editing: { device: "Firefox on Linux", name: null, mine: true },
  };
  const opened = server.routes["POST /pieces/12/editing"] as object;
  const answer = await pressSlow(server);
  strike("Not ");
  await answer({ error: "open_elsewhere", status: 409 });
  strike("lost ");
  await settle();
  expect(screen.getByText(/^Not lost/)).toBeTruthy();
  expect(await paragraphs()).toEqual(["Dug."]);
  server.routes["POST /pieces/12/editing"] = opened;
  fireEvent.pointerDown(button("Continue here"));
  fireEvent.click(button("Continue here"));
  strike("now ");
  await settle(300);
  expect(await paragraphs()).toEqual(["Not lost now Dug."]);
  expect(screen.queryByText(/^Not lost now $/)).toBeNull();
});

test("what is typed for a chapter that does not open is shown", async () => {
  const server = open();
  await goTo("Before");
  const answer = await pressSlow(server);
  strike("Not lost");
  await answer({ error: "server_error", status: 500 });
  expect(screen.getByRole("heading", { name: "This cannot be opened now" })).toBeTruthy();
  expect(screen.getByText("Not lost")).toBeTruthy();
});

test("with a screen to touch, the keys of a real keyboard still reach the text", async () => {
  setDeviceFinger(true);
  const server = open();
  await goTo("Before");
  const answer = await pressSlow(server);
  await answer();
  expect(document.activeElement?.tagName).toBe("H1"); // no keyboard comes up over the page
  strike("a");
  expect(document.activeElement).toBe(await text());
  expect(await paragraphs()).toEqual(["aDug."]);
});

test("signing out says so when it has to wait, and is off when someone types", async () => {
  const server = open("/write/11", { "PUT /pieces/11/text": never, "POST /auth/sign-out": null });
  await goTo("Before");
  await type("Long ");
  fireEvent.click(button("Sign out"));
  await settle(1_000);
  fireEvent.keyDown(await text(), { key: "a" });
  await settle(10_000);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(button("Sign out"));
  await settle(2_100);
  expect(screen.getByRole("dialog").textContent).toMatch(/kept on this device/);
  expect(server.count("POST /auth/sign-out")).toBe(0);
});

test("a note of a section is one step to undo for each visit", async () => {
  open();
  await goTo("They met");
  const field = details().getByLabelText<HTMLTextAreaElement>("Note");
  const made = await editor();
  const { state } = made;
  const write = (value: string) => {
    fireEvent.change(field, { target: { value } });
  };
  act(() => {
    field.focus();
  });
  write("Ask Ruth a");
  write("Ask Ruth ab");
  act(() => {
    field.blur();
    field.focus();
  });
  write("Ask Ruth abc");
  const note = async () => (await editor()).state.doc.child(1).attrs.note as string;
  act(() => {
    field.blur();
    made.commands.undo();
  });
  expect(await note()).toBe("Ask Ruth ab");
  act(() => {
    made.commands.undo();
  });
  expect((await editor()).state.doc.toJSON()).toEqual(state.doc.toJSON());
});

const wait = { timeout: 6000 };
const signedOut = { error: "not_signed_in", status: 401 };

test("when the session ends, the page stays under the sign-in, and is saved after it", async () => {
  const server = open("/write/11", {
    "PUT /pieces/11/text": signedOut,
    "POST /auth/options": { challenge_id: "c", options: {} },
    "POST /auth/verify": me,
  });
  passkey.startAuthentication.mockResolvedValue({ id: "k" });
  await goTo("Before");
  await type("Long ");
  const dialog = await screen.findByRole("dialog", { name: "Sign in to go on" }, wait);
  // No key that is still coming presses a button.
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Sign in to go on" }));
  expect((await text()).textContent).toContain("Long Before");
  expect(screen.getByText("Sign in to save")).toBeTruthy();
  const recovery = within(dialog).getByRole("link", { name: /recovery code/ });
  expect(recovery.getAttribute("target")).toBe("_blank");

  fireEvent.click(within(dialog).getByRole("button", { name: "Not now" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(button("Sign in"));
  server.routes["PUT /pieces/11/text"] = { revision: 5, words: 1, saved_at: "" };
  fireEvent.click(
    within(await screen.findByRole("dialog", {}, wait)).getByRole("button", { name: "Sign in" }),
  );
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  await screen.findByText("All changes saved");
  expect(JSON.stringify(server.bodies["PUT /pieces/11/text"])).toContain("Long Before");
  expect(server.count("POST /pieces/11/editing")).toBe(1);
}, 15_000);

test("the sign-in does not open while someone types", async () => {
  open("/write/11", { "PUT /pieces/11/text": signedOut });
  await goTo("Before");
  await type("Long ");
  const dom = await text();
  for (let at = 0; at < 8; at++) {
    fireEvent.keyDown(dom, { key: "a" });
    await settle(500);
    expect(screen.queryByRole("dialog")).toBeNull();
  }
  expect(screen.getByText("Sign in to save")).toBeTruthy();
  await screen.findByRole("dialog", {}, wait);
}, 15_000);

test("if someone else signs in there, the page is left, and the words stay for their owner", async () => {
  const other = { ...me, user_key: "b", display_name: "Second Person" };
  const server = open("/write/11", {
    "PUT /pieces/11/text": signedOut,
    "POST /auth/options": { challenge_id: "c", options: {} },
    "POST /auth/verify": other,
  });
  passkey.startAuthentication.mockResolvedValue({ id: "k" });
  await goTo("Before");
  await type("Long ");
  const dialog = await screen.findByRole("dialog", {}, wait);
  fireEvent.click(within(dialog).getByRole("button", { name: "Sign in" }));
  await screen.findByText("Second Person");
  await screen.findByRole("heading", { name: "Outline" });
  await settle(200);
  expect(screen.queryByText(/not been sent/)).toBeNull();
  expect([...kept.all.values()]).toMatchObject([{ user: "a", piece: 11 }]);
  expect(server.count("PUT /pieces/11/text")).toBe(1);
  expect(server.count("POST /pieces/11/versions")).toBe(0);
}, 15_000);

test("someone else signs in while the storage does not answer: the text is gone at once", async () => {
  const { of } = kept;
  const put = () => new Promise<never>((_, no) => setTimeout(no, 5_000, new Error("late")));
  browser.drafts = () => ({ put, putNow: () => false, remove: put, replace: put, of });
  const other = { ...me, user_key: "b", display_name: "Second Person" };
  open("/write/11", {
    "PUT /pieces/11/text": signedOut,
    "POST /auth/options": { challenge_id: "c", options: {} },
    "POST /auth/verify": other,
  });
  passkey.startAuthentication.mockResolvedValue({ id: "k" });
  await goTo("Before");
  await type("Long ");
  const dialog = await screen.findByRole("dialog", {}, wait);
  fireEvent.click(within(dialog).getByRole("button", { name: "Sign in" }));
  await settle(300);
  expect(document.body.textContent).not.toContain("Before anything");
  expect(screen.queryByRole("button", { name: /^Go on as/ })).toBeNull();
  await screen.findByRole("heading", { name: /has words here that are not saved/ }, wait);
  expect(button("Go on as Second Person")).toBeTruthy();
}, 15_000);

test("after words are discarded, the text as it is now can be written in", async () => {
  const server = open("/write/11", {
    "PUT /pieces/11/text": { error: "changed_since", status: 409 },
    "POST /pieces/11/versions": { error: "bad_text", status: 422 },
  });
  await goTo("Before");
  await type("Long ");
  await screen.findByText(/could not accept something/, {}, wait);
  server.routes["POST /pieces/11/editing"] = {
    token: "v",
    piece: { ...hall, revision: 9, text: { type: "doc", content: [p("As it is now.")] } },
  };
  fireEvent.click(button("Discard"));
  fireEvent.click(button("Discard them"));
  await waitFor(async () => {
    expect((await text()).textContent).toBe("As it is now.");
  }, wait);
  expect((await text()).getAttribute("contenteditable")).toBe("true");
  expect(kept.all.size).toBe(0);
}, 15_000);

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

const version = {
  ...{ id: 70, created_at: hall.updated_at, by: "Test Admin", words: 3, reason: "unsent" },
  ...{ name: null, device: null, from_title: null },
};

test("changed elsewhere: the words are kept, the new text comes by itself, and it is said", async () => {
  const loose = sample();
  loose.can_undo = { id: 9, code: "add" };
  loose.made = { piece_id: 31, heading_id: null };
  loose.loose.push(piece(31, "A rented hall"));
  const server = open("/write/11", {
    "PUT /pieces/11/text": { error: "changed_since", status: 409 },
    "POST /pieces/11/versions": version,
    "POST /versions/70/as-loose-piece": { piece_id: 31, outline: loose },
  });
  await goTo("Before");
  await type("Long ");
  server.routes["POST /pieces/11/editing"] = {
    token: "v",
    piece: { ...hall, revision: 9, text: { type: "doc", content: [p("As it is now.")] } },
  };
  expect((await screen.findByRole("alert", {}, wait)).textContent).toMatch(
    /changed in another place. It is kept with the earlier versions/,
  );
  await waitFor(async () => {
    expect((await text()).textContent).toBe("As it is now.");
  }, wait);
  expect((await text()).getAttribute("contenteditable")).toBe("true");
  expect(server.bodies["POST /pieces/11/versions"]).toMatchObject({ reason: "unsent" });
  expect(JSON.stringify(server.bodies["POST /pieces/11/versions"])).toContain("Long Before");
  expect(kept.all.size).toBe(0);
  // What was kept can be seen beside the text as it is now.
  const seen = screen.getByRole("link", { name: "See them in earlier versions" });
  expect(seen.getAttribute("href")).toBe("/write/11/versions?version=70&with=now");

  const writeText = vi.fn(() => Promise.resolve());
  vi.stubGlobal("navigator", Object.assign(navigator, { clipboard: { writeText } }));
  fireEvent.click(button("Copy the words"));
  await screen.findByText(/Copied/);
  expect(writeText).toHaveBeenCalledWith(
    expect.stringMatching(/^Long Before anything else\.\n\nThe/),
  );
  fireEvent.click(button("Make a loose piece"));
  await screen.findByText("The words are a loose piece now.");
  expect(screen.getByRole("link", { name: "Open it" }).getAttribute("href")).toBe("/write/31");
}, 15_000);

test("taken over elsewhere: it is said where, the words are kept, and can be gone on with here", async () => {
  const server = open("/write/11", {
    "PUT /pieces/11/text": { error: "moved_elsewhere", status: 409 },
    "POST /pieces/11/versions": version,
    "GET /pieces/11": {
      ...hall,
      editing: { device: "Chrome on Windows", name: "Test Admin", mine: true, idle_seconds: 5 },
    },
  });
  await goTo("Before");
  await type("Long ");
  const alert = await screen.findByText(/You went on writing on Chrome on Windows/, {}, wait);
  expect(alert.textContent).toMatch(/kept with the earlier versions/);
  expect((await text()).getAttribute("contenteditable")).toBe("false");
  expect(button("Copy the words")).toBeTruthy();
  expect(screen.queryByText(/marks are not copied/)).toBeNull(); // the earlier version has them
  fireEvent.click(button("Continue here"));
  await waitFor(() => {
    expect(server.count("POST /pieces/11/editing")).toBe(2);
  });
  expect(server.bodies["POST /pieces/11/editing"]).toMatchObject({ take: true });
  await waitFor(async () => {
    expect((await text()).getAttribute("contenteditable")).toBe("true");
  });
}, 15_000);

test("a piece that is gone for good leaves its words to copy or to make a loose piece of", async () => {
  const added = sample();
  added.can_undo = { id: 9, code: "add" };
  added.made = { piece_id: 31, heading_id: null };
  // Another window has just added a chapter, which comes first.
  added.front.push(piece(50, "Blank"));
  added.loose.push(piece(31, "A rented hall"));
  const server = open("/write/11", {
    "PUT /pieces/11/text": { error: "not_found", status: 404 },
    "POST /pieces/11/versions": { error: "not_found", status: 404 },
    "POST /outline/pieces": added,
    "POST /pieces/31/editing": {
      token: "w",
      piece: { ...hall, id: 31, revision: 1, text: { type: "doc", content: [p("")] } },
    },
    "PUT /pieces/31/text": { revision: 2, words: 1, saved_at: "" },
    "POST /pieces/31/editing/leave": null,
  });
  await goTo("Before");
  await type("Long ");
  expect((await screen.findByRole("alert", {}, wait)).textContent).toMatch(/no longer there/);
  expect(kept.all.size).toBe(1);
  fireEvent.click(button("Make a loose piece"));
  await screen.findByText("The words are a loose piece now.");
  expect(server.bodies["PUT /pieces/31/text"]).toMatchObject({ token: "w", revision: 1 });
  expect(JSON.stringify(server.bodies["PUT /pieces/31/text"])).toContain("Long Before");
  await waitFor(() => {
    expect(kept.all.size).toBe(0);
  });
}, 15_000);

test("a lost answer to that never puts the words into a piece that may be another one", async () => {
  const added = sample();
  added.can_undo = { id: 9, code: "add" };
  added.front.push(piece(50, "Blank"));
  added.loose.push(piece(31, "A rented hall"));
  const server = open("/write/11", {
    "PUT /pieces/11/text": { error: "not_found", status: 404 },
    "POST /pieces/11/versions": { error: "not_found", status: 404 },
  });
  await goTo("Before");
  await type("Long ");
  await screen.findByRole("alert", {}, wait);
  server.routes["POST /outline/pieces"] = () => {
    server.routes["GET /outline"] = added;
    return { error: "unavailable", status: 503 };
  };
  fireEvent.click(button("Make a loose piece"));
  await screen.findByText(/not certain which loose piece was made/, {}, wait);
  expect(server.calls.filter((call) => /pieces\/(31|50)/.test(call))).toEqual([]);
  expect(kept.all.size).toBe(1);
  expect(button("Copy the words")).toBeTruthy();
}, 15_000);

test("a piece that went into another: it is said into which, as the server answers it", async () => {
  const server = open("/write/11", {
    "PUT /pieces/11/text": { error: "not_found", status: 404 },
    "POST /pieces/11/versions": { ...version, from_title: "A rented hall", piece_id: 12 },
  });
  await goTo("Before");
  await type("Long ");
  await screen.findByText(/it was combined with “Breaking ground” in another place/, {}, wait);
  expect(screen.getByRole("link", { name: "Open where it is now" }).getAttribute("href")).toBe(
    "/write/12",
  );
  expect(server.count("GET /versions/70")).toBe(0);
}, 15_000);

test("a refused text is said plainly, and stays to be put right", async () => {
  const server = open("/write/11", { "PUT /pieces/11/text": { error: "bad_text", status: 422 } });
  await goTo("Before");
  await type("Long ");
  expect((await screen.findByRole("alert", {}, wait)).textContent).toMatch(
    /could not accept something.*kept on this device/,
  );
  expect((await text()).getAttribute("contenteditable")).toBe("true");
  expect(kept.all.size).toBe(1);
  server.routes["PUT /pieces/11/text"] = { revision: 5, words: 1, saved_at: "" };
  await type("Very ");
  await screen.findByText("All changes saved", {}, wait);
  expect(screen.queryByRole("alert")).toBeNull();
}, 15_000);

test("changed elsewhere, and the words are not accepted either: that is said, and they can be copied", async () => {
  open("/write/11", {
    "PUT /pieces/11/text": { error: "changed_since", status: 409 },
    "POST /pieces/11/versions": { error: "bad_text", status: 422 },
  });
  await goTo("Before");
  await type("Long ");
  const alert = await screen.findByText(/could not accept something/, {}, wait);
  expect(alert.textContent).not.toMatch(/deleted/);
  expect(button("Copy the words")).toBeTruthy();
  expect(screen.getByText("Planning notes and marks are not copied.")).toBeTruthy();
  expect(button("Show the text as it is now")).toBeTruthy();
  expect(kept.all.size).toBe(1);
}, 15_000);

test("with many unsent texts three are named, and the rest are counted", async () => {
  for (let id = 101; id <= 106; id++)
    kept.all.set(`d${id}`, {
      ...{ id: `d${id}`, user: "a", piece: id, title: `Piece ${id}`, token: "old", base: 4 },
      ...{ text: { type: "doc" }, sent: null, at: 5, count: 1 },
    });
  const routes: Record<string, object> = {};
  for (let id = 101; id <= 106; id++) routes[`PUT /pieces/${id}/text`] = unavailable;
  open("/outline", routes);
  const said = await screen.findByText(/have not been sent yet/, {}, wait);
  await settle(200);
  expect(said.textContent).toMatch(/in “Piece 101”, “Piece 102”, “Piece 103”, and 3 more have/);
}, 15_000);

test("words of an earlier window are back when the piece is opened, and it says from when", async () => {
  const at = new Date();
  at.setHours(9, 5, 0);
  kept.all.set("x", {
    ...{ id: "x", user: "a", piece: 11, title: "A rented hall", token: "old", base: 4 },
    ...{
      text: { type: "doc", content: [p("Typed on the train.")] },
      sent: null,
      at: at.getTime(),
      count: 1,
    },
  });
  const server = open("/write/11", {
    // The server is not ready for it at first, but opens the piece.
    "PUT /pieces/11/text": unavailable,
  });
  expect((await text()).textContent).toBe("Typed on the train.");
  expect(await screen.findByText(/Your unsent words from 9:05\sAM are back/)).toBeTruthy();
  server.routes["PUT /pieces/11/text"] = { revision: 5, words: 1, saved_at: "" };
  await screen.findByText("All changes saved", {}, wait);
  expect(kept.all.size).toBe(0);
}, 15_000);

test("offline and back are said aloud, a save is not", async () => {
  const server = open();
  await goTo("Before");
  const aloud = () => document.querySelector("[aria-live=polite].sr-only")?.textContent;
  await type("Long ");
  await screen.findByText("All changes saved", {}, wait);
  expect(aloud()).toBe("");
  server.routes["PUT /pieces/11/text"] = unavailable;
  await type("Very ");
  await screen.findByText(/Not saved yet: the server is not ready/, {}, wait);
  expect(screen.getByText("Your words are kept on this device")).toBeTruthy();
  expect(aloud()).toMatch(/kept on this device/);
  server.routes["PUT /pieces/11/text"] = { revision: 6, words: 1, saved_at: "" };
  window.dispatchEvent(new Event("online"));
  await screen.findByText("All changes saved", {}, wait);
  expect(aloud()).toBe("All changes are saved again.");
}, 15_000);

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

test("letters typed for one chapter never go into another, and are shown instead", async () => {
  const server = open("/write/11", { "PUT /pieces/11/text": never });
  await goTo("They met");
  await type("Long ");
  const press = async (name: string) => {
    fireEvent.click(chapters().getByRole("link", { name }));
    (document.activeElement as HTMLElement).blur();
    await settle();
  };
  await press("2. Breaking ground");
  strike("for two ");
  fireEvent.click(chapters().getByRole("link", { name: /Finding a home$/ }));
  await settle(200);
  expect((await text()).textContent).not.toContain("for two");
  expect(screen.getByText(/^You typed this for “2\. Breaking ground”/)).toBeTruthy();
  expect(screen.getByText(/^for two/)).toBeTruthy();
  // In the chapter itself only what was typed on this way goes in by itself.
  expect(screen.queryByRole("button", { name: "Put it in here" })).toBeNull();
  await press("2. Breaking ground");
  strike("and more ");
  await settle(4_000);
  expect(location.pathname).toBe("/write/12");
  expect(await paragraphs()).toEqual(["and more Dug."]);
  // It does not go over words that are marked.
  const made = await editor();
  act(() => void made.commands.selectAll());
  act(() => void made.commands.setTextSelection({ from: 1, to: 5 }));
  fireEvent.click(button("Put it in here"));
  await settle();
  expect(await paragraphs()).toEqual(["and for two more Dug."]);
  expect(screen.queryByText(/^You typed this/)).toBeNull();
  expect(document.activeElement).toBe(await text());
  act(() => void made.commands.undo());
  expect(await paragraphs()).toEqual(["and more Dug."]);
  act(() => void made.commands.redo());
  await settle(5_000);
  expect(JSON.stringify(server.bodies["PUT /pieces/12/text"])).toContain("and for two more Dug.");
});

test("a letter that is quicker than the jump to a section is in that section", async () => {
  open();
  await goTo("They met");
  const link = chapters().getByRole("link", { name: /Finding a home$/ });
  link.focus();
  fireEvent.click(link);
  strike("ab");
  await settle(200);
  await type("c");
  expect(await paragraphs()).toContain("abcFinding a home");
});

test("letters typed after “Write” are for the chapter that it led to then", async () => {
  const server = open("/write/11", { "PUT /pieces/11/text": never });
  await goTo("They met");
  await type("Long ");
  const link = screen.getByRole("link", { name: "Write" });
  link.focus();
  fireEvent.click(link);
  strike("for one ");
  await settle(4_000);
  // It is this chapter, so nobody goes anywhere, and the cursor stays where it was.
  expect(location.pathname).toBe("/write/11");
  expect((await text()).textContent).toContain("Long for one They met");
  fireEvent.click(chapters().getByRole("link", { name: "2. Breaking ground" }));
  await settle(4_000);
  await settle(500);
  fireEvent.click(screen.getByRole("link", { name: "Write" }));
  await settle(4_000);
  expect(location.pathname).toBe("/write/12");
  expect(await paragraphs()).toEqual(["Dug."]);
  expect(server.count("PUT /pieces/12/text")).toBe(0);
});

test("after Back no letter goes into the text that is about to leave", async () => {
  const server = open();
  await goTo("Before");
  fireEvent.click(chapters().getByRole("link", { name: "2. Breaking ground" }));
  await settle(500);
  const dug = await text();
  expect(document.activeElement).toBe(dug);
  // The address is the other one at once, and the page a moment later.
  history.replaceState({ idx: 0 }, "", "/write/11");
  window.dispatchEvent(new PopStateEvent("popstate", { state: { idx: 0 } }));
  expect(dug.isConnected).toBe(true);
  expect(document.activeElement).not.toBe(dug);
  strike("ab");
  await settle(500);
  expect(location.pathname).toBe("/write/11");
  expect((await text()).textContent).toContain("ab");
  expect(server.count("PUT /pieces/12/text")).toBe(0);
});

test("after “Stay here” they are shown until they are closed", async () => {
  open("/write/11", { "PUT /pieces/11/text": never });
  keepNothing();
  await goTo("They met");
  await type("Long ");
  fireEvent.click(chapters().getByRole("link", { name: "2. Breaking ground" }));
  (document.activeElement as HTMLElement).blur();
  strike("for two");
  await settle(4_000);
  fireEvent.click(button("Stay here"));
  await settle();
  fireEvent.click(chapters().getByRole("link", { name: "1. A rented hall" }));
  await settle(200);
  expect((await text()).textContent).not.toContain("for two");
  expect(screen.getByText("for two")).toBeTruthy();
  // Neither button takes the keys away from the text.
  const box = within(screen.getByRole("region", { name: "Typed for another page" }));
  const writeText = vi.fn(() => Promise.resolve());
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  for (const name of ["Copy", "Close"]) {
    const one = box.getByRole("button", { name });
    one.focus();
    fireEvent.click(one);
    await settle();
    expect(document.activeElement).toBe(await text());
  }
  expect(writeText).toHaveBeenCalledWith("for two");
  expect(screen.queryByText("for two")).toBeNull();
});

test("a chapter that opens while someone is on the way to the next leaves them the keys", async () => {
  const server = open();
  await goTo("Before");
  const answer = await pressSlow(server);
  strike("two ");
  server.routes["GET /pieces/13"] = never;
  server.routes["POST /pieces/13/editing"] = never;
  fireEvent.click(chapters().getByRole("link", { name: "3. The new building" }));
  strike("three");
  await answer();
  await settle(500);
  expect(location.pathname).toBe("/write/13");
  expect(await screen.findByText(/^You typed this for “2\. Breaking ground”/)).toBeTruthy();
});

test("what was typed for a chapter is still there after signing in again, for that person", async () => {
  const server = open();
  await goTo("Before");
  const opened = server.routes["POST /pieces/12/editing"] as object;
  const answer = await pressSlow(server);
  strike("Not lost ");
  await answer({ error: "not_signed_in", status: 401 });
  await screen.findByRole("heading", { name: "Sign in" });
  expect(screen.queryByText(/Not lost/)).toBeNull();
  server.routes["POST /pieces/12/editing"] = opened;
  const signIn = async (who: object) => {
    passkey.startAuthentication.mockResolvedValue({ id: "k" });
    server.routes["POST /auth/options"] = { challenge_id: "c", options: {} };
    server.routes["POST /auth/verify"] = who;
    server.routes["GET /me"] = who;
    fireEvent.click(button("Sign in"));
    await settle(500);
  };
  await signIn({ ...me, user_key: "b" });
  expect(await paragraphs()).toEqual(["Dug."]);
  expect(screen.queryByText(/Not lost/)).toBeNull();
  server.routes["POST /auth/sign-out"] = null;
  fireEvent.click(button("Sign out"));
  // It waits for what the tests before this one never answered.
  await settle(20_000);
  await screen.findByRole("heading", { name: "Sign in" });
  // At the front of the book, where it is shown, and then in the chapter, where it is not.
  await signIn(me);
  expect(location.pathname).not.toBe("/write/12");
  expect(screen.getByText(/^Not lost/)).toBeTruthy();
  fireEvent.click(chapters().getByRole("link", { name: "2. Breaking ground" }));
  await settle(500);
  expect((await paragraphs()).join()).not.toContain("Not lost ");
  fireEvent.click(button("Put it in here"));
  expect((await paragraphs()).join()).toContain("Not lost ");
  expect(screen.queryByText(/^You typed this/)).toBeNull();
});

test("the window asks before it closes over letters that no text has taken", async () => {
  const server = open();
  await goTo("Before");
  expect(closing()).toBe(false);
  const answer = await pressSlow(server);
  strike("Not ");
  expect(closing()).toBe(true);
  // Called off, they are shown, and are still nowhere else.
  fireEvent.click(chapters().getByRole("link", { name: "1. A rented hall" }));
  await answer();
  const shown = within(await screen.findByRole("region", { name: "Typed for another page" }));
  expect(closing()).toBe(true);
  fireEvent.click(shown.getByRole("button", { name: "Close" }));
  await settle();
  expect(closing()).toBe(false);
});

test("the window asks before it closes over a chapter's note that failed, on every page", async () => {
  const server = open("/write/11", { "PATCH /outline/items": unavailable, "GET /passkeys": [] });
  await text();
  fireEvent.change(details().getByLabelText("Note"), { target: { value: "Ask Ruth" } });
  expect(closing()).toBe(true);
  await settle(6_000);
  expect(server.count("PATCH /outline/items")).toBe(1);
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  await screen.findByRole("navigation", { name: "Settings sections" });
  await settle(6_000);
  expect(closing()).toBe(true);
});

test("the window asks before it closes over a title that is typed, or on its way", async () => {
  let answer: (it: object) => void = () => undefined;
  open("/write/11", { "PATCH /outline/items": () => new Promise((done) => (answer = done)) });
  await text();
  const title = screen.getByRole("textbox", { name: /^Title/ });
  fireEvent.change(title, { target: { value: "A hired hall" } });
  await settle();
  expect(closing()).toBe(true);
  fireEvent.blur(title);
  await settle();
  expect(closing()).toBe(true);
  answer(changed(sample(), { piece_id: 11 }, { title: "A hired hall" }));
  await settle(200);
  expect(closing()).toBe(false);
});

const second = { ...me, user_key: "b", display_name: "Second Person" };
/** Another window of this browser has signed someone else in. */
const switchTo = (server: ReturnType<typeof open>) => {
  server.session.is = "b";
  server.routes["GET /me"] = second;
};

test("after someone else signed in elsewhere, nothing opens in their name", async () => {
  const server = open();
  await goTo("Before");
  switchTo(server);
  fireEvent.click(chapters().getByRole("link", { name: "2. Breaking ground" }));
  await screen.findByText("Second Person", {}, wait);
  await screen.findByRole("heading", { name: "Outline" });
  expect(server.names["POST /pieces/12/editing"]).toBe("a");
}, 15_000);

test("nor is a note saved in their name, and it waits for its owner", async () => {
  const server = open("/write/11", { "PATCH /outline/items": sample() });
  await text();
  switchTo(server);
  fireEvent.change(details().getByLabelText("Note"), { target: { value: "Ask Ruth" } });
  await screen.findByText("Second Person", {}, wait);
  expect(server.names["PATCH /outline/items"]).toBe("a");
  expect([...(unsaved.get("a")?.notes ?? [])]).toEqual([["11", "Ask Ruth"]]);
  expect(unsaved.get("b")?.notes.size ?? 0).toBe(0);
  expect(screen.queryByText(/Ask Ruth/)).toBeNull();
}, 15_000);

test("whoever leaves right after a letter comes back to the place after it", async () => {
  let piece = hall;
  open("/write/11", {
    "POST /pieces/11/editing": () => ({ token: "t", piece }),
    "PUT /pieces/11/text": (body: { text: PieceText["text"] }) => {
      piece = { ...hall, revision: piece.revision + 1, text: body.text };
      return { revision: piece.revision, words: 1, saved_at: hall.updated_at };
    },
  });
  await goTo("Before");
  await type("Long");
  fireEvent.click(screen.getByRole("link", { name: "Settings" }));
  for (let at = 0; at < 10; at++) await settle();
  fireEvent.click(screen.getByRole("link", { name: "Write" }));
  for (let at = 0; at < 10; at++) await settle();
  await settle(500);
  await type(" ago. ");
  expect((await text()).textContent).toContain("Long ago. ");
});

/** Clicks, letters, slow answers, dialogs and jumps, in any order. */
const seeds = process.env.SEEDS?.split("-").map(Number) ?? [1, 12];
const [firstSeed = 1, lastSeed = firstSeed] = seeds;
for (let seed = firstSeed; seed <= lastSeed; seed++)
  test(`each letter is in its own chapter, once and in order, or is shown (${seed})`, async () => {
    let state = seed;
    const below = (n: number) => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    const texts = new Map<number, PieceText>([[11, hall]]);
    for (const [id, title] of [
      [12, "Breaking ground"],
      [13, "The new building"],
    ] as const) {
      const content = [p("Dug."), h(1, `Section of ${title}`, `sec${id}`), p("Deep.")];
      texts.set(id, { ...hall, id, number: id - 10, title, text: { type: "doc", content } });
    }
    const slowly = async <T,>(answer: () => T) => {
      await new Promise((done) => setTimeout(done, [0, 0, 300, 1_000, 4_000][below(5)]));
      return answer();
    };
    const routes: Record<string, unknown> = {};
    for (const id of texts.keys()) {
      const now = () => texts.get(id) as PieceText;
      let token = 0;
      routes[`GET /pieces/${id}`] = () =>
        slowly(() => ({ ...now(), editing: { device: "Firefox", name: null, mine: true } }));
      routes[`POST /pieces/${id}/editing`] = () =>
        slowly(() =>
          id === 13 && below(2) === 0
            ? { error: "open_elsewhere", status: 409 }
            : { token: `${id}-${++token}`, piece: now() },
        );
      routes[`POST /pieces/${id}/editing/leave`] = null;
      routes[`PUT /pieces/${id}/text`] = (body: { text: PieceText["text"] }) =>
        slowly(() => {
          const revision = now().revision + 1;
          texts.set(id, { ...now(), text: body.text, revision });
          return { revision, words: 1, saved_at: hall.updated_at };
        });
    }
    // Where nothing can be kept, the dialog comes.
    if (below(2) === 0) keepNothing();
    open("/write/11", routes);
    await settle(5_000);

    /** The letters that were typed in one go, and for which chapter. */
    const runs: { for: number; letters: string }[] = [];
    let aim = 11;
    let isNew = true;
    let count = 0;
    const log: string[] = [];
    const field = () => {
      const active = document.activeElement;
      return active?.matches(".text[contenteditable='true']") === true
        ? (active as HTMLElement & { editor: Editor })
        : null;
    };
    const shownHere = () => Number(location.pathname.split("/").at(-1));
    const letter = () => {
      const one = String.fromCodePoint(0x4e00 + count);
      const inText = field();
      const target = document.activeElement ?? document.body;
      if (target.closest("dialog") !== null) return;
      const isLeft = fireEvent.keyDown(target, { key: one });
      if (inText !== null) {
        act(() => {
          inText.editor.view.dispatch(inText.editor.state.tr.insertText(one));
        });
        aim = shownHere();
      } else if (isLeft) return; // nothing takes it, as on a button
      count += 1;
      const last = runs.at(-1);
      if (isNew || last?.for !== aim) runs.push({ for: aim, letters: one });
      else last.letters += one;
      isNew = false;
    };
    for (let step = 0; step < 40; step++) {
      const what = below(10);
      const dialog = screen.queryByRole("dialog");
      if (dialog !== null) {
        const stays = below(2) === 0;
        log.push(stays ? "stay" : "go on");
        fireEvent.click(
          within(dialog).getByRole("button", { name: stays ? "Stay here" : "Go on" }),
        );
        if (stays) aim = shownHere();
        isNew = true;
      } else if (what < 5) {
        log.push("type");
        for (let left = 1 + below(4); left > 0; left--) {
          letter();
          await settle([0, 20, 200][below(3)]);
        }
      } else if (what < 8) {
        const links = [...document.querySelectorAll<HTMLAnchorElement>("nav a[href^='/write']")];
        const link = links[below(links.length)];
        if (link !== undefined) {
          log.push(`click ${link.pathname}${link.hash}`);
          const last = lastPlace(me.user_key)?.piece;
          // A browser takes the focus from the text.
          link.focus();
          fireEvent.click(link);
          aim = Number(link.pathname === "/write" ? last : link.pathname.split("/").at(-1));
          isNew = true;
        }
      } else if (what === 8) {
        const take = screen.queryByRole("button", { name: "Continue here" });
        const paper = document.querySelector(".paper");
        log.push(take === null ? "press" : "take over");
        if (paper !== null) fireEvent.pointerDown(paper);
        if (take !== null) fireEvent.click(take);
        if (paper !== null || take !== null) aim = shownHere();
        isNew = true;
      } else {
        const put = screen.queryAllByRole("button", { name: "Put it in here" })[0];
        if (put !== undefined) {
          log.push("put in");
          fireEvent.pointerDown(put);
          put.focus();
          fireEvent.click(put);
          aim = shownHere();
          isNew = true;
        }
      }
      await settle([0, 50, 400, 2_000, 6_000][below(5)]);
    }
    for (let round = 0; round < 3; round++) {
      const dialog = screen.queryByRole("dialog");
      if (dialog !== null)
        fireEvent.click(within(dialog).getByRole("button", { name: "Stay here" }));
      await settle(20_000);
    }
    const places = new Map<string, string>();
    for (const [id, one] of texts) places.set(`${id}`, JSON.stringify(one.text));
    const said = [...document.querySelectorAll(".held-words")].map((one) => one.textContent);
    places.set("shown", said.join(" "));
    const all = [...places.values()].join(" ");
    const story = `${log.join(", ")}\n${JSON.stringify(runs)}\n${JSON.stringify(said)}\n${all.replaceAll(/[ -~]+/g, " ")}`;
    for (const run of runs) {
      expect(all.split(run.letters).length - 1, `${run.letters} once: ${story}`).toBe(1);
      const where = [...places].find(([, words]) => words.includes(run.letters))?.[0];
      expect([`${run.for}`, "shown"], `${run.letters} in ${where}: ${story}`).toContain(where);
    }
  }, 30_000);

test("the cursor is where it was left only in the text that it was left in", async () => {
  const at = async () => (await editor()).state.selection.head;
  const { content } = hall.text as { content: object[] };
  const visit = async (revision: number, blocks = content, stored?: object) => {
    cleanup(); // which notes the place once more
    if (stored !== undefined) localStorage.setItem("clc.write.last.a", JSON.stringify(stored));
    const piece = { ...hall, revision, text: { type: "doc", content: blocks } };
    open("/write/11", { "POST /pieces/11/editing": { token: "t", piece } });
    return at();
  };
  open();
  await goTo("wet Sunday");
  const position = await at();
  const { size } = (await editor()).state.doc.content;
  const left = { piece: 11, position, revision: 4, size };
  expect(await visit(4)).toBe(position);
  expect(await visit(5, content, left)).toBe(position); // its last words were saved after that
  expect(await visit(6, content, left)).toBe(1);
  expect(await visit(3, content, left)).toBe(1);
  expect(
    await visit(5, [p("Another text, and as long as it has to be for that place.")], left),
  ).toBe(1);
  // As it was stored before there was a revision with it, and what makes no sense.
  expect(await visit(4, content, { piece: 11, position })).toBe(1);
  expect(await visit(4, content, { ...left, position: size + 9 })).toBe(1);
});

test("the place goes with the text as it was last saved", async () => {
  open();
  await goTo("wet Sunday");
  await type("very ");
  await settle(5_000);
  expect(lastPlace("a")).toMatchObject({ piece: 11, revision: 4 });
  await goTo("out of tune");
  expect(lastPlace("a")).toMatchObject({ piece: 11, revision: 5 });
});
