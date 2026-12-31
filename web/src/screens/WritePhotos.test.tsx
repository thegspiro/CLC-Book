/** The photos of a text on the writing screen: their panel, what is said, and what is waited for. */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../App";
import "../screens/Write"; // or it would be loaded while the clock of the tests stands still
import { fakeServer, me, setDeviceFinger, setWidth } from "../testing";
import { sample } from "../writing/sample";
import { block, heading, line, photo, words } from "../writing/sampleText";
import type { PhotoAttrs } from "../writing/photos/shape";
import type { PieceText } from "../writing/types";
import { unsaved } from "../writing/unsaved";
import { photosModel, photo as record } from "../photos/sample";
import { subjectsModel } from "../subjects/sample";

vi.mock("@simplewebauthn/browser", () => ({ browserSupportsWebAuthn: () => true }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("jest", { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
});
afterEach(() => {
  vi.useRealTimers();
  unsaved.clear();
});

const hall: PieceText = {
  ...{ id: 11, kind: "chapter", place: "body", number: 1, title: "A rented hall" },
  ...{ status: "drafting", note: "", words: 20, revision: 4, updated_at: "2026-03-01T09:00:00Z" },
  editing: null,
  text: block(
    "doc",
    heading(1, "The first gathering", "gathering"),
    line(words("Then Thomas came with the piano.")),
    photo(1, "one"),
    line(words("The end.")),
    photo(2, "two", { size: "half", caption: [words("Own words")] }),
  ),
};
const shown = {
  ...{ photo_id: 1, caption: [words("The "), words("old", "italic"), words(" hall")] },
  ...{ credit: "Photo: Ann Lee", width: 1200, height: 800, state: "ready", removed: false },
};
const both = [shown, { ...shown, photo_id: 2, width: 4000, height: 3000, credit: "" }];

function open(more: Record<string, object | null | ((body: unknown) => object)> = {}, hash = "") {
  history.replaceState(null, "", `/write/11${hash}`);
  let revision = hall.revision;
  const server = fakeServer({
    "GET /me": me,
    "GET /outline": sample(),
    "POST /pieces/11/editing": { token: "t", piece: hall },
    "POST /pieces/11/editing/leave": null,
    "PUT /pieces/11/text": () => ({ revision: ++revision, words: 1, saved_at: hall.updated_at }),
    "GET /outline/marks": { pieces: [] },
    "GET /notes": { pieces: [] },
    "GET /tags": { pieces: [] },
    "GET /pieces/11/photos": both,
    ...more,
  });
  render(
    <App origin="https://book.example.org" site={{ public_origin: "https://book.example.org" }} />,
  );
  return server;
}
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const editor = async () => {
  const dom = await screen.findByRole("textbox", { name: /^Text of/ });
  return (dom as HTMLElement & { editor: Editor }).editor;
};
const details = () => within(screen.getByRole("region", { name: "Details" }));
const button = (name: string | RegExp) => details().getByRole("button", { name });
const photos = async () =>
  (await editor()).state.doc.children
    .filter(({ type }) => type.name === "photo")
    .map(({ attrs }) => attrs as PhotoAttrs);

async function choose(id: string) {
  const { state, view } = await editor();
  let at = -1;
  state.doc.forEach((node, pos) => {
    if (node.attrs.id === id.padEnd(12, "0")) at = pos;
  });
  act(() => {
    view.focus();
    view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, at)));
  });
  await settle(200);
}

test("the text comes with the sizes of its photos, and without them after a moment", async () => {
  let answer: (() => void) | null = null;
  open({
    "GET /pieces/11/photos": (() =>
      new Promise((resolve) => {
        answer = () => {
          resolve(both);
        };
      })) as unknown as () => object,
  });
  await settle(100);
  expect(screen.queryByRole("textbox", { name: /^Text of/ })).toBeNull();
  expect(screen.getByText("Opening the page")).toBeTruthy();
  await settle(3_000);
  expect(screen.getByRole("textbox", { name: /^Text of/ })).toBeTruthy();
  const picture = () => document.querySelector("figure img");
  expect(picture()).toBeNull();
  act(() => answer?.());
  await settle();
  expect(picture()).not.toBeNull();
});

test("a selected photo has its panel, and its words are said", async () => {
  open();
  await settle();
  await choose("one");
  expect(details().getByRole("heading", { level: 2, name: "Photo" })).toBeTruthy();
  const sizes = details().getAllByRole("radio");
  expect(sizes.map((one) => (one as HTMLInputElement).checked)).toEqual([true, false, false]);
  // Each shows one word, which its whole name has in it for whoever speaks to the device.
  const shown = sizes.map((one) => one.closest("label")?.textContent ?? "");
  expect(shown).toEqual(["Wide", "Half", "Page"]);
  sizes.forEach((one, at) => {
    expect(one.getAttribute("aria-label")?.toLowerCase()).toContain(shown[at]?.toLowerCase());
  });
  fireEvent.click(details().getByRole("radio", { name: "Half as wide as the text" }));
  expect((await photos())[0]).toMatchObject({ size: "half", caption: null });
  expect(details().getByText("Half as wide as the text")).toBeTruthy();
  expect(details().getByRole("link", { name: "Open the photo" }).getAttribute("href")).toBe(
    "/photos/1",
  );
  expect(document.body.textContent).toContain(
    "Photo, half as wide as the text: The old hall. Photo: Ann Lee.",
  );
  // It is saved, and is one step to undo.
  await settle(5_000);
  act(
    () =>
      void (document.querySelector(".text") as never as { editor: Editor }).editor.commands.undo(),
  );
  await settle(200);
  expect((await photos())[0]).toMatchObject({ size: "text" });
});

test("it says when a photo is too small for its size, and what would do", async () => {
  open();
  await settle();
  await choose("one");
  expect(details().getByText(/too small to print well at this size/).textContent).toContain(
    "Half as wide as the text it prints well.",
  );
  fireEvent.click(details().getByRole("radio", { name: "Half as wide as the text" }));
  await settle(200);
  expect(details().queryByText(/too small to print well/)).toBeNull();
});

test("a caption for this place begins with that of the library, and can give way to it", async () => {
  open();
  await settle();
  await choose("one");
  const tick = () => details().getByRole("checkbox", { name: "Use the caption of the library" });
  expect(tick()).toHaveProperty("checked", true);
  expect(details().queryByRole("textbox", { name: "Caption for this place" })).toBeNull();
  expect(details().getByText("The old hall")).toBeTruthy();
  fireEvent.click(tick());
  await settle(200);
  expect((await photos())[0]?.caption).toEqual(shown.caption);
  const field = details().getByRole("textbox", { name: "Caption for this place" });
  expect(field.innerHTML).toContain("<em>old</em>");
  const caption = (field as HTMLElement & { editor: Editor }).editor;
  act(() => {
    caption.view.focus();
    caption.view.dispatch(caption.state.tr.insertText("Our ", 1));
  });
  await settle(200);
  expect(document.querySelector("figcaption")?.textContent).toBe("Our The old hall Photo: Ann Lee");
  // Nothing in it is no caption at all, and not that of the library.
  act(() => {
    caption.commands.selectAll();
    caption.commands.deleteSelection();
  });
  await settle(200);
  expect((await photos())[0]?.caption).toEqual([]);
  expect(details().getByText(/without a caption here/)).toBeTruthy();
  // Neither tags nor suggestions can stand in one.
  expect(details().queryByRole("button", { name: /Tag/ })).toBeNull();
  fireEvent.click(tick());
  expect((await photos())[0]?.caption).toBeNull();
});

test("a caption that is too long is not taken, and it says so", async () => {
  open();
  await settle();
  await choose("two");
  const field = details().getByRole("textbox", { name: "Caption for this place" });
  const caption = (field as HTMLElement & { editor: Editor }).editor;
  act(() => {
    caption.view.focus();
    caption.view.dispatch(caption.state.tr.insertText("x".repeat(2_000), 1));
  });
  await settle(200);
  expect((await photos())[1]?.caption).toEqual([words("Own words")]);
  expect(field.textContent).toBe("Own words");
  expect(details().getByRole("alert").textContent).toMatch(/at most 2,000 characters/);
});

test("up, down, and out of the text, with the keys where they were", async () => {
  open();
  await settle();
  await choose("one");
  const up = button("Move up");
  up.focus();
  fireEvent.click(up);
  await settle(200);
  const names = (await editor()).state.doc.children.map(({ type }) => type.name);
  expect(names).toEqual(["heading", "photo", "paragraph", "paragraph", "photo"]);
  expect(document.activeElement).toBe(button("Move up"));
  fireEvent.click(button("Move up"));
  await settle(200);
  expect(button("Move up").getAttribute("aria-disabled")).toBe("true");
  expect(button("Move down").getAttribute("aria-disabled")).toBeNull();
  expect(details().getByText("It is at the beginning now.")).toBeTruthy();
  fireEvent.click(button("Move down"));
  await settle(200);
  expect(details().getByText("It is below “The first gathering” now.")).toBeTruthy();
  fireEvent.click(button("Take out of the text"));
  await settle(200);
  expect(await photos()).toHaveLength(1);
  expect(document.activeElement).toBe((await editor()).view.dom);
});

test.each([
  [{ removed: true }, /removed from your photos.*not printed/],
  [{ state: "faulty" }, /cannot be shown/],
  [{ state: "waits", width: null, height: null }, /being prepared/],
])("the panel says what is the matter with one: %o", async (more, said) => {
  open({ "GET /pieces/11/photos": [{ ...shown, ...more }, both[1] ?? {}] });
  await settle();
  await choose("one");
  expect(details().getByText(said)).toBeTruthy();
});

test("where the details are not beside the page, a press on a photo shows them", async () => {
  setWidth(24);
  setDeviceFinger(true);
  open();
  await settle();
  await choose("one");
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(document.querySelector("figure") as Element);
  await settle();
  const sheet = within(screen.getByRole("dialog", { name: "Photo" }));
  fireEvent.click(sheet.getByRole("button", { name: "Take out of the text" }));
  await settle(200);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await photos()).toHaveLength(1);
});

test("a picture of another page is not pasted, and a file is not opened in the place of the page", async () => {
  open();
  await settle();
  const { view, state } = await editor();
  act(() => {
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, 25)));
    view.pasteHTML('<p>Words</p><img src="https://example.org/a.jpg">');
  });
  await settle();
  const NOT_PASTED = /A picture from elsewhere cannot be put into the text/;
  expect(screen.getByText(NOT_PASTED)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  const drop = (kind: string, types: string[]) => {
    const event = new Event(kind, { bubbles: true, cancelable: true });
    act(() => {
      document.body.dispatchEvent(Object.assign(event, { dataTransfer: { types, files: [] } }));
    });
    return event.defaultPrevented;
  };
  expect(drop("dragover", ["text/plain"])).toBe(false);
  expect(drop("dragover", ["Files"])).toBe(true);
  expect(drop("drop", ["Files"])).toBe(true);
  await settle();
  expect(screen.getByText(NOT_PASTED)).toBeTruthy();
});

// --- choosing one

const library = () =>
  photosModel(
    [
      record(9, { caption: [words("A picnic by "), words("the river", "italic")] as never }),
      record(1, { caption: [words("The hall")] as never }),
    ],
    {},
  ).routes;
const choosing = { ...subjectsModel().routes, ...library() };
const dialog = () => within(screen.getByRole("dialog", { name: "Put a photo into the text" }));
const goTo = async (given: string) => {
  const { state, view } = await editor();
  let at = -1;
  state.doc.descendants((node, pos) => {
    const index = (node.text ?? "").indexOf(given);
    if (index !== -1) at = pos + index;
  });
  act(() => {
    view.focus();
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, at)));
  });
  await settle(200);
};
const byKey = () =>
  fireEvent.keyDown(document.activeElement ?? document.body, {
    ...{ key: "p", ctrlKey: true, altKey: true },
  });

test.each(["the button", "the keys"])(
  "with %s the library opens, and the photo that is chosen is below the paragraph",
  async (way) => {
    const server = open(choosing);
    await settle();
    await goTo("Thomas");
    expect(server.count("GET /photos")).toBe(0);
    if (way === "the keys") byKey();
    else fireEvent.click(screen.getByRole("button", { name: "Photo" }));
    await settle();
    expect(document.activeElement).toBe(dialog().getByRole("searchbox"));
    expect(dialog().getByText("Add photos")).toBeTruthy();
    fireEvent.click(dialog().getByRole("button", { name: /A picnic by the river/ }));
    await settle(300);
    expect(screen.queryByRole("dialog")).toBeNull();
    const names = (await editor()).state.doc.children.map(({ type }) => type.name);
    expect(names).toEqual(["heading", "paragraph", "photo", "photo", "paragraph", "photo"]);
    expect((await photos())[0]).toMatchObject({ photo_id: 9, size: "text", caption: null });
    const figure = document.querySelector("figure");
    expect(figure?.classList.contains("ProseMirror-selectednode")).toBe(true);
    expect(figure?.querySelector("figcaption em")?.textContent).toBe("the river");
    expect(document.activeElement).toBe((await editor()).view.dom);
    expect(details().getByRole("heading", { level: 2, name: "Photo" })).toBeTruthy();
    act(() => {
      (document.querySelector(".text") as never as { editor: Editor }).editor.commands.undo();
    });
    expect(await photos()).toHaveLength(2);
  },
);

test("Cancel and Escape change nothing, and give the keys back to the text", async () => {
  open(choosing);
  await settle();
  await goTo("Thomas");
  byKey();
  await settle();
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await settle();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await photos()).toHaveLength(2);
  expect(document.activeElement).toBe((await editor()).view.dom);
});

test("a photo is put in no other text than the one that it was chosen for", async () => {
  open(choosing);
  await settle();
  await goTo("Thomas");
  byKey();
  await settle();
  act(() => {
    (document.querySelector(".text") as never as { editor: Editor }).editor.setEditable(false);
  });
  fireEvent.click(dialog().getByRole("button", { name: /A picnic/ }));
  await settle();
  expect(dialog().getByRole("alert").textContent).toMatch(/so no photo was put in/);
  expect(await photos()).toHaveLength(2);
});

test("on a phone Photo is in the menu of styles, and is among the keys", async () => {
  setWidth(24);
  setDeviceFinger(true);
  open(choosing);
  await settle();
  expect(screen.queryByRole("button", { name: "Photo" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Style/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: /^Photo/ }));
  await settle();
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: /^Style/ }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Keyboard shortcuts" }));
  expect(screen.getByText("Put a photo into the text")).toBeTruthy();
});

const selected = () => document.querySelector("figure.ProseMirror-selectednode");
const GONE = "What this link led to is not in the text any more.";

test("a link to a photo selects it and shows it", async () => {
  const seen: Element[] = [];
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
    seen.push(this);
  });
  open({}, "#two000000000");
  await settle(300);
  expect(selected()?.textContent).toContain("Own words");
  expect(seen.at(-1)).toBe(selected());
  expect(screen.queryByText(GONE)).toBeNull();
  expect(details().getByRole("heading", { level: 2, name: "Photo" })).toBeTruthy();
  expect(document.activeElement).toBe((await editor()).view.dom);
});

test("a link to a photo that is gone says so", async () => {
  open({}, "#three0000000");
  await settle(300);
  expect(selected()).toBeNull();
  expect(screen.getByText(GONE)).toBeTruthy();
});

test("a chapter that begins with a photo opens at its first line, as any other does", async () => {
  const text = block("doc", photo(3, "zero"), heading(1, "The first gathering", "gathering"));
  open({ "POST /pieces/11/editing": { token: "t", piece: { ...hall, text } } });
  await settle(300);
  expect(selected()).toBeNull();
  expect((await editor()).state.selection).toBeInstanceOf(TextSelection);
});

test("the caption for this place comes back when that of the library was only tried", async () => {
  open();
  await settle();
  await choose("two");
  const tick = () => details().getByRole("checkbox", { name: "Use the caption of the library" });
  fireEvent.click(tick());
  expect((await photos())[1]).toMatchObject({ caption: null });
  fireEvent.click(tick());
  expect((await photos())[1]?.caption).toMatchObject([{ text: "Own words" }]);
});

test("the second press of a double one in the dialog does nothing on the page behind", async () => {
  open(choosing);
  await settle();
  await goTo("Thomas");
  byKey();
  await settle();
  const pressed = vi.fn();
  const behind = document.querySelector("h1") as Element;
  for (const kind of ["mousedown", "click"]) behind.addEventListener(kind, pressed);
  fireEvent.click(dialog().getByRole("button", { name: /A picnic/ }), { detail: 1 });
  const again = (detail: number) => {
    for (const kind of ["mousedown", "mouseup", "click"] as const)
      fireEvent(behind, new MouseEvent(kind, { detail, bubbles: true, cancelable: true }));
  };
  again(2);
  expect(pressed).not.toHaveBeenCalled();
  expect(selected()).not.toBeNull();
  // The next one is meant.
  again(1);
  expect(pressed).toHaveBeenCalledTimes(2);
  again(2);
  expect(pressed).toHaveBeenCalledTimes(4);
});

test("in Editing, where there is no room for a button, Photo is at the end of Cite", async () => {
  setWidth(60);
  open(choosing);
  await settle();
  await goTo("Thomas");
  fireEvent.click(screen.getByRole("button", { name: "Editing" }));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Cite" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /^Photo/ }));
  await settle();
  fireEvent.click(dialog().getByRole("button", { name: /A picnic/ }));
  await settle();
  expect(await photos()).toHaveLength(3);
});
