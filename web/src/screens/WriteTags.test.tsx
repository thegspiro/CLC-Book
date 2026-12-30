/** Tagging people, places, and things on the writing screen. */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../App";
import "../screens/Write"; // or it would be loaded while the clock of the tests stands still
import { gone, some, subjectsModel, thomas, tommy } from "../subjects/sample";
import { fakeServer, me, setDeviceFinger, setWidth } from "../testing";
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
    ...model.routes,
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

/** The answer to "Save and tag" waits until it is let go. */
function held() {
  let letGo: () => void = () => undefined;
  const waits = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  const { model, server } = open();
  const make = model.routes["POST /subjects"] as (body: unknown) => object;
  server.routes["POST /subjects"] = async (body) => {
    const made = make(body);
    await waits;
    return made;
  };
  return { model, letGo };
}
test.each(["Cancel", "Back to the list"])(
  "an answer that comes after %s tags nothing",
  async (way) => {
    const { model, letGo } = held();
    await goTo("piano", true);
    fireEvent.click(button("Tag"));
    await settle();
    fireEvent.click(dialog().getByRole("button", { name: "New place" }));
    fireEvent.click(dialog().getByRole("button", { name: "Save and tag" }));
    await settle();
    if (way === "Cancel") {
      // By its Escape, twice: there is no such button on the form.
      fireEvent.click(dialog().getByRole("button", { name: "Back to the list" }));
      fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    } else fireEvent.click(dialog().getByRole("button", { name: way }));
    letGo();
    await settle(400);
    expect(model.now.subjects.at(-1)?.name).toBe("piano");
    expect((await all()).map(({ excerpt }) => excerpt)).toEqual(["Tom", "Avery"]);
    expect(screen.queryByRole("dialog") === null).toBe(way === "Cancel");
  },
);

test("words that have changed since are not tagged, and it says so", async () => {
  open();
  await goTo("Thomas Avery", true);
  fireEvent.click(button("Tag"));
  await settle();
  const { view } = await editor();
  act(() => {
    view.dispatch(view.state.tr.insertText("Oh. ", 1));
  });
  fireEvent.keyDown(dialog().getByRole("combobox"), { key: "Enter" });
  await settle();
  expect(dialog().getByRole("alert").textContent).toMatch(/have changed/);
  expect((await all()).map(({ excerpt }) => excerpt)).toEqual(["Tom", "Avery"]);
});

test("a lost answer, and then Back, or the dialog closed and opened: still one record", async () => {
  const { server, model } = open({}, [gone]);
  const make = model.routes["POST /subjects"] as (body: unknown) => object;
  let isLost = true;
  server.routes["POST /subjects"] = (body) => {
    const made = make(body);
    return isLost ? { error: "unavailable", status: 503 } : made;
  };
  const press = (name: string) => {
    fireEvent.click(dialog().getByRole("button", { name }));
  };
  const read = () => server.count("GET /subjects");
  await goTo("Thomas Avery", true);
  fireEvent.click(button("Tag"));
  await settle();
  press("New person");
  const before = read();
  press("Save and tag");
  await settle();
  expect(read()).toBe(before + 1);
  press("Back to the list");
  // It was made after all, and is there to choose.
  expect(dialog().getAllByRole("option")).toHaveLength(1);
  press("New person");
  press("Save and tag");
  await settle();
  press("Back to the list");
  press("Cancel");
  fireEvent.click(button("Tag"));
  await settle();
  isLost = false;
  press("New person");
  press("Save and tag");
  await settle();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(model.now.subjects.map((one) => one.name)).toEqual(["Poe, Cy", "Avery, Thomas"]);
  // Once that has succeeded, another with the same name is another person.
  await goTo("piano", true);
  fireEvent.click(button("Tag"));
  await settle();
  fireEvent.change(dialog().getByRole("combobox"), { target: { value: "Thomas Avery" } });
  press("New person");
  press("Save and tag");
  await settle();
  expect(model.now.subjects).toHaveLength(3);
});

test.each(["removed", "merged", "picked"])(
  "a lost answer whose record is %s is used no more",
  async (what) => {
    const { server, model } = open();
    const make = model.routes["POST /subjects"] as (body: unknown) => object;
    server.routes["POST /subjects"] = (body) => {
      make(body);
      return { error: "unavailable", status: 503 };
    };
    const press = (name: string) => {
      fireEvent.click(dialog().getByRole("button", { name }));
    };
    await goTo("piano", true);
    fireEvent.click(button("Tag"));
    await settle();
    press("New place");
    press("Save and tag");
    await settle();
    const first = model.now.subjects.at(-1);
    if (what === "removed") Object.assign(first ?? {}, { removed: true });
    if (what === "merged") Object.assign(first ?? {}, { merged_into: thomas.id });
    press("Back to the list");
    if (what === "picked") {
      fireEvent.click(dialog().getByRole("option"));
      await settle(400);
      await goTo("The end", true);
      fireEvent.click(button("Tag"));
      await settle();
      fireEvent.change(dialog().getByRole("combobox"), { target: { value: "piano" } });
    }
    server.routes["POST /subjects"] = make;
    press("New place");
    press("Save and tag");
    await settle(400);
    expect(screen.queryByRole("dialog")).toBeNull();
    const last = model.now.subjects.at(-1);
    expect(last).toMatchObject({ name: "piano", removed: false, merged_into: null });
    expect(last?.id).not.toBe(first?.id);
    expect((await all()).map(({ subject_id }) => subject_id)).toContain(last?.id);
  },
);

test("with nothing typed none is chosen until an arrow is pressed", async () => {
  open();
  await goTo("piano", true);
  fireEvent.click(button("Tag"));
  await settle();
  const field = dialog().getByRole("combobox");
  const chosen = () =>
    dialog()
      .queryAllByRole("option")
      .findIndex((one) => one.getAttribute("aria-selected") === "true");
  fireEvent.change(field, { target: { value: "" } });
  expect(chosen()).toBe(-1);
  expect(field.hasAttribute("aria-activedescendant")).toBe(false);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.keyDown(field, { key: "ArrowUp" });
  expect(chosen()).toBe(dialog().getAllByRole("option").length - 1);
  fireEvent.change(field, { target: { value: " " } });
  fireEvent.keyDown(field, { key: "ArrowDown" });
  expect(chosen()).toBe(0);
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
  fireEvent.click(screen.getByRole("menuitem", { name: /^Tag/ }));
  await settle();
  fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
  fireEvent.click(button("Editing"));
  expect(button("Tag")).toBeTruthy();
});

test("with a finger there is room: Tag in the menu below 68rem, the text size in the details above", async () => {
  setDeviceFinger(true);
  setWidth(56);
  open();
  await goTo("piano", true);
  expect(screen.queryByRole("button", { name: "Tag" })).toBeNull();
  act(() => {
    setWidth(80);
  });
  expect(button("Tag")).toBeTruthy();
  expect(details().getByRole("group", { name: "Text size" })).toBeTruthy();
  expect(screen.getAllByRole("group", { name: "Text size" })).toHaveLength(1);
  act(() => {
    setWidth(100);
  });
  expect(details().queryByRole("group", { name: "Text size" })).toBeNull();
  expect(screen.getAllByRole("group", { name: "Text size" })).toHaveLength(1);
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
