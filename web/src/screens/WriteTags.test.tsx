/** Tagging people, places, and things on the writing screen. */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../App";
import "../screens/Write"; // or it would be loaded while the clock of the tests stands still
import { gone, some, subjectsModel, thomas, tommy } from "../subjects/sample";
import { fakeServer, me, setWidth } from "../testing";
import { sample } from "../writing/sample";
import { block, footnote, heading, line, said, words } from "../writing/sampleText";
import { tagsOf } from "../writing/tags/reading";
import type { TagAttrs } from "../writing/tags/shape";
import type { PieceText } from "../writing/types";
import { unsaved } from "../writing/unsaved";

vi.mock("@simplewebauthn/browser", () => ({ browserSupportsWebAuthn: () => true }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("jest", { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
});
afterEach(() => {
  vi.useRealTimers();
  unsaved.clear();
});

const tagged = (text: string, id: string, more: Partial<TagAttrs> = {}) => ({
  ...{ type: "text", text },
  marks: [
    {
      type: "tag",
      attrs: { id: id.padEnd(12, "0"), subject_id: thomas.id, sub: "", listed: true, ...more },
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
    line(words("Then Thomas Avery came with the piano.")),
    line(words("Later "), tagged("Tom", "tom", { subject_id: tommy.id }), words(" left.")),
    line(
      words("They sang."),
      footnote("fn", said(words("So says "), tagged("Avery", "inside", { sub: "letters" }))),
    ),
    line(words("The end.")),
  ),
};

function open(more: Record<string, object | null | ((body: unknown) => object)> = {}, all = some) {
  history.replaceState(null, "", "/write/11");
  let revision = hall.revision;
  const model = subjectsModel(all);
  const server = fakeServer({
    "GET /me": me,
    "GET /outline": sample(),
    "POST /pieces/11/editing": { token: "t", piece: hall },
    "POST /pieces/11/editing/leave": null,
    "PUT /pieces/11/text": () => ({ revision: ++revision, words: 1, saved_at: hall.updated_at }),
    "GET /outline/marks": { pieces: [] },
    "GET /notes": { pieces: [] },
    "GET /tags": {
      pieces: [
        {
          piece_id: 11,
          tags: [{ id: "old", subject_id: thomas.id, sub: "not now", listed: true }],
        },
        {
          piece_id: 13,
          tags: [{ id: "far", subject_id: thomas.id, sub: "early ministry", listed: true }],
        },
      ],
    },
    ...model.routes,
    ...more,
  });
  const site = { public_origin: "https://book.example.org" };
  render(<App origin={site.public_origin} site={site} />);
  return { server, model };
}
const editor = async () => {
  const dom = await screen.findByRole("textbox", { name: /^Text of/ });
  return (dom as HTMLElement & { editor: Editor }).editor;
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const details = () => within(screen.getByRole("region", { name: "Details" }));
const dialog = () => within(screen.getByRole("dialog"));
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const press = (key: string, on: Element | null = document.activeElement) =>
  fireEvent.keyDown(on ?? document.body, { key, ctrlKey: true, altKey: true });

/** Selects these words, or puts the cursor before them. */
async function goTo(given: string, isSelected = false) {
  const { state, view } = await editor();
  let found = -1;
  state.doc.descendants((node, pos) => {
    const index = (node.text ?? "").indexOf(given);
    if (index !== -1 && found === -1) found = pos + index;
  });
  act(() => {
    view.focus();
    const to = isSelected ? found + given.length : found;
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, found, to)));
  });
  await settle(200);
}
const all = async () => tagsOf((await editor()).state.doc);

test("select a name, press Tag, and the record that fits it best is there to choose", async () => {
  const { server } = open();
  await goTo("Thomas Avery", true);
  expect(server.count("GET /subjects")).toBe(0);
  fireEvent.click(button("Tag"));
  await settle();
  const field = dialog().getByRole("combobox", { name: "Find a person, place, or thing" });
  expect(field).toHaveProperty("value", "Thomas Avery");
  expect(document.activeElement).toBe(field);
  const options = dialog().getAllByRole("option");
  // Neither one that was removed, nor one that was merged into another.
  expect(options.map((one) => one.textContent)).toEqual([
    "Avery, ThomasPerson. Also Tom, Brother Avery",
  ]);
  fireEvent.keyDown(field, { key: "Enter" });
  await settle();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect((await all())[0]).toMatchObject({ subject_id: thomas.id, excerpt: "Thomas Avery" });
  expect(details().getByRole("heading", { name: "Avery, Thomas" })).toBeTruthy();
  // It is saved, and is one step to undo.
  await settle(5_000);
  expect(JSON.stringify(server.bodies["PUT /pieces/11/text"])).toContain('"type":"tag"');
  const { commands } = await editor();
  act(() => void commands.undo());
  expect(await all()).toHaveLength(2);
});

test("with the keys, for the word at the cursor, and not in Focus, where it is not seen", async () => {
  open();
  await goTo("piano");
  press("t");
  await settle();
  expect(dialog().getByRole("combobox")).toHaveProperty("value", "piano");
  expect(dialog().getByText(/No name has these words/)).toBeTruthy();
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  expect(await all()).toHaveLength(2);
  press("0");
  press("t");
  await settle();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a new person has the name turned round, and one try after another makes one record", async () => {
  let tries = 0;
  const { server, model } = open(
    {
      "POST /subjects": (body) => {
        const { key } = body as { key: string };
        // The first is made, but its answer is lost.
        const made = (model.routes["POST /subjects"] as (body: unknown) => object)(body);
        Object.assign(server.routes, model.routes);
        expect(key).toMatch(/^[a-z0-9]{12}$/);
        return ++tries === 1 ? { error: "unavailable", status: 503 } : made;
      },
    },
    [gone],
  );
  await goTo("Thomas Avery", true);
  fireEvent.click(button("Tag"));
  await settle();
  expect(dialog().getByText(/There are no people, places, or things yet/)).toBeTruthy();
  fireEvent.click(dialog().getByRole("button", { name: "New person" }));
  const name = dialog().getByLabelText("Name");
  expect(name).toHaveProperty("value", "Avery, Thomas");
  fireEvent.click(dialog().getByRole("button", { name: "Save and tag" }));
  await settle();
  expect(dialog().getByRole("alert").textContent).toMatch(/server is not ready/);
  fireEvent.change(name, { target: { value: "Avery, Thomas J." } });
  fireEvent.click(dialog().getByRole("button", { name: "Save and tag" }));
  await settle();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(model.now.subjects.map((one) => one.name)).toEqual(["Poe, Cy", "Avery, Thomas J."]);
  expect((await all())[0]?.subject_id).toBe(model.now.subjects[1]?.id);
});

test("a new thing says what kind of thing it is", async () => {
  const { model } = open();
  await goTo("piano", true);
  fireEvent.click(button("Tag"));
  await settle();
  fireEvent.click(dialog().getByRole("button", { name: "New thing" }));
  fireEvent.change(dialog().getByLabelText("What kind of thing"), { target: { value: "other" } });
  fireEvent.click(dialog().getByRole("button", { name: "Save and tag" }));
  await settle();
  expect(model.now.subjects.at(-1)).toMatchObject({ kind: "thing", thing: "other", name: "piano" });
});

test("the details of a tag: a passing mention, a subheading, another record, and off", async () => {
  const { model } = open();
  await goTo("Tom", true);
  const panel = () => within(details().getByRole("region", { name: /^Tag: / }));
  // The record was merged into another, which is the one that counts.
  expect(panel().getByRole("heading", { name: "Avery, Thomas" })).toBeTruthy();
  fireEvent.click(panel().getByRole("checkbox", { name: "Passing mention" }));
  expect((await all())[0]).toMatchObject({ listed: false });
  const field = panel().getByLabelText("Subheading");
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: "his " } });
  fireEvent.change(field, { target: { value: "his youth" } });
  await settle(200);
  expect((await all())[0]).toMatchObject({ sub: "his youth" });
  // Of this chapter as it is now, and of the others.
  const used = panel().getByRole("group", { name: "Subheadings used before" });
  expect(
    within(used)
      .getAllByRole("button")
      .map((one) => one.textContent),
  ).toEqual(["early ministry", "letters"]);
  fireEvent.click(within(used).getByText("early ministry"));
  expect((await all())[0]).toMatchObject({ sub: "early ministry", listed: false });
  expect(panel().getByText("1 other place in this chapter")).toBeTruthy();
  fireEvent.click(panel().getByRole("button", { name: "Another person or place" }));
  await settle();
  const search = dialog().getByRole("combobox");
  fireEvent.change(search, { target: { value: "hill" } });
  fireEvent.click(dialog().getByRole("option", { name: /Hill Street Hall/ }));
  await settle();
  const hill = model.now.subjects.find((one) => one.name === "Hill Street Hall");
  expect((await all())[0]).toMatchObject({ subject_id: hill?.id, listed: false });
  fireEvent.click(panel().getByRole("button", { name: "Take the tag off" }));
  await settle();
  expect(await all()).toHaveLength(1);
  expect(details().getByRole("heading", { name: "This section" })).toBeTruthy();
});

test("where two tags are on the same words, both are there, and each goes by itself", async () => {
  open();
  await goTo("Tom", true);
  fireEvent.click(button("Tag"));
  await settle();
  fireEvent.change(dialog().getByRole("combobox"), { target: { value: "lantern" } });
  fireEvent.keyDown(dialog().getByRole("combobox"), { key: "Enter" });
  await settle();
  expect(details().getByRole("heading", { name: "Tags here" })).toBeTruthy();
  const panels = details().getAllByRole("region", { name: /^Tag: / });
  expect(panels).toHaveLength(2);
  fireEvent.click(
    within(panels[0] as HTMLElement).getByRole("button", { name: /Take the tag off/ }),
  );
  await settle(200);
  expect((await all()).map(({ excerpt }) => excerpt)).toEqual(["Tom", "Avery"]);
  expect(details().getByRole("region", { name: "Tag: The Lantern" })).toBeTruthy();
});

test("a tag whose record was removed, or is not there, says so", async () => {
  const text = block(
    "doc",
    line(
      tagged("Cy", "cy", { subject_id: gone.id }),
      words(" and "),
      tagged("Bo", "bo", { subject_id: 99_999 }),
    ),
  );
  open({ "POST /pieces/11/editing": { token: "t", piece: { ...hall, text } } });
  await goTo("Cy", true);
  expect(details().getByText(/This was removed from your people and places/)).toBeTruthy();
  await goTo("Bo", true);
  expect(details().getByText(/is not in your people and places/)).toBeTruthy();
});

test("a tag in a footnote is shown with it, and its words can be tagged there", async () => {
  open();
  const { view, state } = await editor();
  let at = 0;
  state.doc.descendants((node, pos) => {
    if (node.type.name === "footnote") at = pos + 1;
  });
  act(() => {
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, at)));
  });
  await settle(200);
  expect(details().getByRole("heading", { name: "Footnote 1" })).toBeTruthy();
  expect(details().getByRole("region", { name: "Tag: Avery, Thomas" })).toBeTruthy();
  const field = details().getByRole("textbox", { name: "Words of the footnote" });
  const own = (field as HTMLElement & { editor: Editor }).editor;
  // Words that are typed there leave the tag as it is.
  act(() => {
    own.commands.focus("start");
    own.view.dispatch(own.state.tr.insertText("Hm. ", 1));
  });
  await settle(400);
  expect((await all())[1]).toMatchObject({
    excerpt: "Avery",
    sub: "letters",
    before: "Hm. So says ",
  });
  act(() => {
    own.view.dispatch(own.state.tr.setSelection(TextSelection.create(own.state.doc, 8, 12)));
  });
  fireEvent.click(details().getByRole("button", { name: "Tag" }));
  await settle();
  expect(dialog().getByRole("combobox")).toHaveProperty("value", "says");
  fireEvent.change(dialog().getByRole("combobox"), { target: { value: "zoe" } });
  fireEvent.keyDown(dialog().getByRole("combobox"), { key: "Enter" });
  await settle(400);
  expect((await all()).map(({ excerpt }) => excerpt)).toEqual(["Tom", "says", "Avery"]);
  // The tag is a step of its own to undo.
  const { commands } = await editor();
  act(() => void commands.undo());
  await settle(400);
  expect((await all()).map(({ before }) => before)).toEqual(["Later ", "Hm. So says "]);
});

test("on a phone it is in the menu of styles in Writing, and a button in Editing", async () => {
  setWidth(24);
  open();
  await goTo("piano", true);
  expect(screen.queryByRole("button", { name: "Tag" })).toBeNull();
  fireEvent.click(button(/^Style/));
  fireEvent.click(screen.getByRole("menuitem", { name: /^Tag a person/ }));
  await settle();
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  fireEvent.click(button("Editing"));
  expect(button("Tag")).toBeTruthy();
});

test("records that cannot be read are asked for again", async () => {
  const { server, model } = open({ "GET /subjects": { error: "unavailable", status: 503 } });
  await goTo("Thomas", true);
  fireEvent.click(button("Tag"));
  await settle();
  expect(dialog().getByRole("alert").textContent).toMatch(/could not be read/);
  Object.assign(server.routes, model.routes);
  fireEvent.click(dialog().getByRole("button", { name: "Try again" }));
  await waitFor(() => {
    expect(dialog().getAllByRole("option")).toHaveLength(1);
  });
});
