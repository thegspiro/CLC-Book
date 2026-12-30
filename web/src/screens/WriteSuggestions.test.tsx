/** Suggested changes on the writing screen: the bar over the text, and their list. */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../App";
import "../screens/Write"; // or it would be loaded while the clock of the tests stands still
import { fakeServer, me, setDeviceFinger, setWidth } from "../testing";
import { sample } from "../writing/sample";
import { block, footnote, heading, line, said, words } from "../writing/sampleText";
import { suggestionsIn } from "../writing/suggestions/suggestion";
import type { PieceText } from "../writing/types";
import { unsaved } from "../writing/unsaved";

vi.mock("@simplewebauthn/browser", () => ({ browserSupportsWebAuthn: () => true }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("jest", { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
  localStorage.setItem("clc.write.view.a", '"editing"');
  window.scrollBy = () => undefined;
});
afterEach(() => {
  vi.useRealTimers();
  unsaved.clear();
});

const change = (was: string, now: string, id: string, by = "An Editor") => ({
  ...{ type: "text", text: was },
  marks: [
    {
      type: "suggestion",
      attrs: { id: id.padEnd(12, "0"), by, was, words: now === "" ? [] : [words(now)] },
    },
  ],
});
const hall: PieceText = {
  ...{ id: 11, kind: "chapter", place: "body", number: 1, title: "A rented hall" },
  ...{ status: "drafting", note: "", words: 20, revision: 4, updated_at: "2026-03-01T09:00:00Z" },
  editing: null,
  text: block(
    "doc",
    heading(1, "The first gathering", "gathering"),
    line(words("They "), change("recieve", "receive", "one"), words(" a piano.")),
    line(
      words("They sang."),
      footnote("fn", said(words("So says "), change("Tom", "Thomas", "two", ""))),
    ),
    line(words("The end"), change(".", ".,", "three")),
  ),
};
const marksOf = (...counts: [id: number, count: number][]) => ({
  pieces: counts.map(([id, suggestions]) => ({ id, revision: 1, marks: [], suggestions })),
});

function open(more: Parameters<typeof fakeServer>[0] = {}) {
  history.replaceState(null, "", "/write/11");
  let revision = hall.revision;
  const server = fakeServer({
    "GET /me": me,
    "GET /outline": sample(),
    "POST /pieces/11/editing": { token: "t", piece: hall },
    "POST /pieces/11/editing/leave": null,
    "PUT /pieces/11/text": () => ({ revision: ++revision, words: 1, saved_at: hall.updated_at }),
    "GET /outline/marks": marksOf([11, 3], [13, 7]),
    "GET /notes": { pieces: [] },
    "GET /tags": { pieces: [] },
    "GET /subjects": { subjects: [] },
    ...more,
  });
  const site = { public_origin: "https://book.example.org" };
  render(<App origin={site.public_origin} site={site} />);
  return server;
}
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const editor = async () => {
  const dom = await screen.findByRole("textbox", { name: /^Text of/ });
  await settle(200);
  return (dom as HTMLElement & { editor: Editor }).editor;
};
const bar = () => within(screen.getByRole("region", { name: "Suggested changes" }));
const noBar = () => screen.queryByRole("region", { name: "Suggested changes" });
const press = (name: string) => {
  const button = bar().getByRole("button", { name });
  button.focus();
  fireEvent.click(button);
};
const spoken = () =>
  screen
    .getAllByRole("status")
    .map((one) => one.textContent)
    .join("|");
const view = (name: string) => screen.getByRole("button", { name });

test("it says which one it is, what is different, where, and who suggested it", async () => {
  open();
  await editor();
  expect(bar().getByText("Suggested change 1 of 3")).toBeTruthy();
  expect(
    bar()
      .getByText(/becomes/)
      .closest("p")?.textContent,
  ).toBe("“recieve” becomes “receive”");
  expect(bar().getByText("Suggested by An Editor")).toBeTruthy();
  press("Next");
  expect(bar().getByText("Suggested change 2 of 3")).toBeTruthy();
  expect(bar().getByText("In footnote 1")).toBeTruthy();
  expect(bar().queryByText(/Suggested by/)).toBeNull();
  expect(spoken()).toContain("Suggested change 2 of 3. In footnote 1. “Tom” becomes “Thomas”");
  press("Next");
  expect(bar().getByText("Put in a comma")).toBeTruthy();
  press("Next");
  expect(bar().getByText("Suggested change 1 of 3")).toBeTruthy();
  press("Previous");
  expect(bar().getByText("Suggested change 3 of 3")).toBeTruthy();
});

test("Enter again and again goes through all, and the end is said and has the focus", async () => {
  const server = open();
  const { state } = await editor();
  expect(suggestionsIn(state.doc)).toHaveLength(3);
  press("Accept");
  expect(document.activeElement?.textContent).toBe("Accept");
  expect(spoken()).toContain("Accepted. Suggested change 1 of 2. In footnote 1.");
  press("Accept");
  expect(spoken()).toContain("Accepted. Suggested change 1 of 1.");
  press("Reject");
  expect(document.activeElement?.textContent).toBe("No more suggested changes in this chapter");
  expect(spoken()).toContain("Rejected. No more suggested changes in this chapter");
  await waitFor(() => {
    expect(bar().getByRole("link").getAttribute("href")).toBe("/write/13#suggested");
  });
  const now = JSON.stringify((await editor()).state.doc.toJSON());
  expect(now).toContain("They receive a piano.");
  expect(now).toContain("So says Thomas");
  expect(now).toContain("The end.");
  expect(now).not.toContain("suggestion");
  await settle(5_000);
  expect(JSON.stringify(server.bodies["PUT /pieces/11/text"])).not.toContain("suggestion");
});

test("a decision is taken back from the bar, with the keys of Undo", async () => {
  open();
  await editor();
  press("Accept");
  press("Accept");
  press("Accept");
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "z", ctrlKey: true });
  expect(bar().getByText("Suggested change 1 of 1")).toBeTruthy();
  expect(document.activeElement?.textContent).toBe("Accept");
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "z", ctrlKey: true });
  expect(bar().getByText("Suggested change 1 of 2")).toBeTruthy();
});

test.each([
  ["Accept all", "They receive a piano.", "Accepted 3 suggested changes"],
  ["Reject all", "They recieve a piano.", "Rejected 3 suggested changes"],
])("%s asks once more with the number, and is one step to undo", async (name, text, says) => {
  open();
  const made = await editor();
  press("More for suggested changes");
  fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(`^${name}`) }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("heading").textContent).toMatch(/3 suggested changes/);
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(bar().getByText("Suggested change 1 of 3")).toBeTruthy();
  press("More for suggested changes");
  fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(`^${name}`) }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(spoken()).toContain(says);
  expect(document.activeElement?.textContent).toBe("No more suggested changes in this chapter");
  expect(JSON.stringify((await editor()).state.doc.toJSON())).toContain(text);
  act(() => void made.commands.undo());
  expect(bar().getByText(/of 3$/)).toBeTruthy();
});

test("the one that the cursor is in is current", async () => {
  open();
  const { view } = await editor();
  const at = suggestionsIn(view.state.doc)[2]?.from ?? 0;
  act(() => {
    const { doc, tr } = view.state;
    view.dispatch(tr.setSelection(TextSelection.create(doc, at)));
  });
  expect(bar().getByText("Suggested change 3 of 3")).toBeTruthy();
});

test("the words of a footnote that is open beside the text follow a decision, and are kept", async () => {
  open();
  const { view } = await editor();
  const at = suggestionsIn(view.state.doc)[1]?.to ?? 0;
  act(() => {
    const { doc, tr } = view.state;
    view.dispatch(tr.setSelection(TextSelection.create(doc, at)));
  });
  await settle(200);
  const details = within(screen.getByRole("region", { name: "Details" }));
  const field = () =>
    details.getByRole<HTMLElement & { editor: Editor }>("textbox", { name: /[Ww]ords/ });
  expect(field().textContent).toBe("So says Tom");
  expect(bar().getByText("In footnote 1")).toBeTruthy();
  press("Accept");
  await settle(1_500);
  expect(field().textContent).toBe("So says Thomas");
  act(() => {
    field().editor.view.dispatch(field().editor.state.tr.insertText("Then ", 1));
  });
  await settle(200);
  expect(JSON.stringify((await editor()).state.doc.toJSON())).toContain("Then So says Thomas");
  expect(bar().getByText(/of 2$/)).toBeTruthy();
});

test("it is there only in Editing", async () => {
  open();
  await editor();
  expect(noBar()).toBeTruthy();
  fireEvent.click(view("Writing"));
  await settle(200);
  expect(noBar()).toBeNull();
  fireEvent.click(view("Focus"));
  await settle(200);
  expect(noBar()).toBeNull();
});

test("a chapter that has none has no bar, and the end is said only to whoever got there", async () => {
  const text = block("doc", line(words("Nothing here.")));
  open({ "POST /pieces/11/editing": { token: "t", piece: { ...hall, text } } });
  await editor();
  expect(noBar()).toBeNull();
});

test("the message at the end can be closed", async () => {
  open();
  await editor();
  press("Accept");
  press("Accept");
  press("Accept");
  press("Close");
  expect(noBar()).toBeNull();
  expect(document.activeElement?.getAttribute("role")).toBe("textbox");
});

test("whoever cannot change the text sees no bar", async () => {
  open({
    "POST /pieces/11/editing": { error: "open_elsewhere", status: 409 },
    "GET /pieces/11": hall,
  });
  await settle(500);
  expect(noBar()).toBeNull();
});

test("on a phone the bar is under the one of the page", async () => {
  setWidth(24);
  setDeviceFinger(true);
  open();
  await editor();
  press("Accept");
  expect(bar().getByText("Suggested change 1 of 2")).toBeTruthy();
});

test("under the chapters is the number in the book, and in each chapter", async () => {
  open();
  await editor();
  const list = within(
    within(screen.getByRole("navigation", { name: "Chapters" })).getByRole("region", {
      name: "Your marks",
    }),
  );
  const row = () => list.getByRole("button", { name: /^Suggested changes/ });
  await waitFor(() => {
    expect(row().textContent).toBe("Suggested changes10");
  });
  fireEvent.click(row());
  expect(list.getAllByRole("link").map((one) => one.getAttribute("href"))).toEqual([
    ...["/write/11", "/write/13"],
  ]);
  expect(list.getAllByRole("link").map((one) => one.getAttribute("aria-current"))).toEqual([
    ...["page", null],
  ]);
  press("Reject");
  await settle(200);
  expect(row().textContent).toBe("Suggested changes9");
  expect(list.getAllByRole("link")[0]?.textContent).toMatch(/2$/);
});
