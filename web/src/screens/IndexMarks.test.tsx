import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { App } from "../App";
import { some, subject, subjectsModel, thomas, zoe } from "../subjects/sample";
import { fakeServer, me } from "../testing";
import { forgetChoices } from "../transfer/indexChoices";
import type { IndexMarks, MarkedName, MarkedPlace } from "../transfer/indexMarks";
import { sample } from "../writing/sample";

const site = { public_origin: "https://book.example.org" };
const LIST = "GET /imports/in-the-book";
const READ = "GET /imports/7/index-marks";
const TAKE = "POST /imports/7/index-marks";
const file = { id: 7, file_name: "My book.docx" };

const place = (words: string, more: Partial<MarkedPlace> = {}): MarkedPlace => ({
  ...{ sub: "", before: "Then ", words, after: " came.", was_in: "A rented hall", why: null },
  piece: { id: 11, title: "A rented hall", chapter: 1 },
  ...{ where: "text", heading_id: "gathering000", note_id: null, block: 3 },
  ...{ start: 5, end: 5 + words.length, tagged: [] },
  ...more,
});
const lost = (why: MarkedPlace["why"]) =>
  place("Ruth", { ...{ why, piece: null, where: null, heading_id: null, block: null } });
const name = (called: string, more: Partial<MarkedName> = {}): MarkedName => ({
  ...{ name: called, places: [place(called)], sees: [], lost: [] },
  ...{ subject_ids: [], is_sure: false },
  ...more,
});
const marks = (...names: MarkedName[]): IndexMarks => ({ ...file, names, open: [] });
const ruth = name("Avery, Ruth", {
  places: [place("Ruth Avery"), place("Ruth", { sub: "youth" }), lost("gone")],
  sees: ["Ruthie"],
});
const known = name("Avery, Thomas", { subject_ids: [thomas.id], is_sure: true });
const mortar = name("Mortar");

beforeEach(forgetChoices);

async function open(answer: Parameters<typeof fakeServer>[0][string], imports: object[] = [file]) {
  history.replaceState(null, "", "/people/index-marks");
  const { routes } = subjectsModel(some);
  const server = fakeServer({
    ...{ "GET /me": me, "GET /outline": sample(), ...routes },
    ...{ [LIST]: { imports }, [READ]: answer },
  });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 1, name: "Index marks from Word" });
  return server;
}
const row = async (called: string) => {
  const item = (await screen.findByRole("heading", { level: 3, name: called })).closest("li");
  if (item === null) throw new Error("no such row");
  return within(item);
};
const select = async (called: string) =>
  (await row(called)).getByLabelText<HTMLSelectElement>(/^What is it/);
const shown = async (called: string) => (await select(called)).selectedOptions[0]?.textContent;
const choose = async (called: string, value: string) => {
  fireEvent.change(await select(called), { target: { value } });
};
const press = (called: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name: called }));
const outline = { ...sample(), can_undo: { id: 9, code: "tag" } };
const took = { records: 1, pointers: 1, tags: 3, full: 0, outline };

test("a name with a comma is taken for a person, one from the list for that, others are asked", async () => {
  await open(marks(ruth, known, mortar));
  expect(await shown("Avery, Ruth")).toBe("New person");
  expect(await shown("Avery, Thomas")).toBe("“Avery, Thomas”, a person in your list");
  expect(await shown("Mortar")).toBe("Nothing for now");
  const about = await row("Avery, Ruth");
  about.getByText("3 places in the file");
  about.getByText("Subheading: “youth”");
  about.getByText(/^“Ruthie” leads to it\. It becomes another name, with a pointer/);
  about.getByText("1 place gets no tag. Show the places to see why.");
});

test("a list of names, a place without one, or a name that two have, is no person at once", async () => {
  await open(
    marks(
      name("Avery, Thomas; Avery, Ruth", { places: [], sees: ["Averys"] }),
      name("Gone, Ann", { places: [lost("title")] }),
      name("Avery", { subject_ids: [thomas.id, zoe.id], is_sure: true }),
      name("lantern", { subject_ids: [zoe.id] }),
    ),
  );
  for (const one of ["Avery, Thomas; Avery, Ruth", "Gone, Ann", "Avery", "lantern"])
    expect(await shown(one)).toBe("Nothing for now");
  (await row("Avery")).getByText("Several in your list have this name. Choose which one it is.");
  (await row("lantern")).getByText(/^Your list has “Šimek, Zoë”\. Choose it if/);
});

test("the places lead into the text, and those without a tag say why", async () => {
  await open(
    marks({ ...ruth, places: [...ruth.places, lost("title"), lost("trash"), lost("start")] }),
  );
  const about = await row("Avery, Ruth");
  fireEvent.click(about.getByRole("button", { name: /^Show the places/ }));
  const [first] = about.getAllByRole("link");
  expect(first?.textContent).toBe("Then Ruth Avery came.In “1. A rented hall”");
  expect(first?.getAttribute("href")).toBe("/write/11#gathering000");
  about.getByText("In “1. A rented hall” · Subheading “youth”");
  about.getByText(/^Its line in “A rented hall” was changed or is gone/);
  about.getByText(/^It stood in the title “A rented hall”/);
  about.getByText("“A rented hall” is in the trash.");
  about.getByText(/^It stood at the beginning of a line in “A rented hall”/);
});

test("it asks first, then makes them, and one undo takes the tags off", async () => {
  const server = await open(marks(ruth, known, mortar));
  await choose("Mortar", "subject");
  press("Add 3 names");
  const ask = within(screen.getByRole("dialog"));
  expect(ask.getAllByRole("listitem").map((one) => one.textContent)).toEqual([
    "1 new person",
    "1 new thing",
    "1 name that is in your list already",
    "4 tags in the chapters",
    "1 other name, with its pointer in the index",
  ]);
  server.routes[TAKE] = took;
  const made = subject("Avery, Ruth");
  server.routes["GET /subjects"] = {
    subjects: [...some, { ...made, others: [{ name: "Ruthie", points: true }] }],
  };
  const tagged = ruth.places.map((one) => (one.why === null ? { ...one, tagged: [made.id] } : one));
  server.routes[READ] = marks({
    ...{ ...ruth, places: tagged, subject_ids: [made.id], is_sure: true },
  });
  fireEvent.click(ask.getByRole("button", { name: "Add them" }));
  await screen.findByText(
    /^1 new name in your list, 3 tags in the chapters, and 1 other name with a pointer\./,
  );
  const sent = server.bodies[TAKE] as { names: { name: string; new?: { key: string } }[] };
  const key = sent.names[0]?.new?.key ?? "";
  expect(key).toMatch(/^[a-z0-9]{12}$/);
  const empty = { others: [], note: "" };
  expect(sent.names).toEqual([
    {
      ...{ name: "Avery, Ruth", seen: [] },
      new: { key, kind: "person", thing: null, name: "Avery, Ruth", ...empty },
    },
    { name: "Avery, Thomas", subject_id: thomas.id },
    {
      ...{ name: "Mortar", seen: [] },
      new: {
        key: sent.names[2]?.new?.key,
        ...{ kind: "thing", thing: "subject", name: "Mortar", ...empty },
      },
    },
  ]);
  await screen.findByText("Every name in this file is done.");
  press(/^Done/);
  const done = screen.getByRole("link", { name: "Avery, Ruth" });
  expect(done.getAttribute("href")).toBe(`/people/${made.id}`);

  server.routes["POST /outline/undo"] = sample();
  server.routes[READ] = marks({ ...ruth, subject_ids: [made.id], is_sure: true });
  press("Undo");
  await screen.findByText(/^The tags are off again\. The people, places, and things stay/);
  expect(server.bodies["POST /outline/undo"]).toEqual({ step_id: 9 });
  await row("Avery, Ruth");
});

test("tags that were changed since stay, and that is said", async () => {
  const server = await open(marks(ruth));
  await row("Avery, Ruth");
  server.routes[TAKE] = took;
  press("Add 1 name");
  fireEvent.click(screen.getByRole("button", { name: "Add it" }));
  await screen.findByText(/^1 new name in your list/);
  server.routes["POST /outline/undo"] = { ...sample(), tags_left: 2 };
  press("Undo");
  await screen.findByText(
    "2 tags stay, because they were changed since. Any others are off again. The people, places, and things stay in your list.",
  );
});

test("a chapter that is open is named before, and one that somebody writes in stops it", async () => {
  const hall = { id: 11, title: "A rented hall", chapter: 1 };
  const server = await open({ ...marks(ruth), open: [{ ...hall, mine: true }] });
  await screen.findByText(/^You have “A rented hall” open for writing in another window/);
  server.routes[TAKE] = { error: "still_writing", piece_id: 11, status: 409 };
  press("Add 1 name");
  fireEvent.click(screen.getByRole("button", { name: "Add it" }));
  await screen.findByText(
    "Nothing was done, because someone else is writing in “A rented hall”. Try again when they have paused.",
  );
});

test("a name that is said is turned round for a person only", async () => {
  const server = await open(marks(name("Ann Roe")));
  await choose("Ann Roe", "person");
  (await row("Ann Roe")).getByText("It goes into your list as “Roe, Ann”, as an index prints it.");
  await choose("Ann Roe", "place");
  expect((await row("Ann Roe")).queryByText(/^It goes into your list/)).toBeNull();
  await choose("Ann Roe", "person");
  server.routes[TAKE] = { status: 409, error: "changed_since" };
  press("Add 1 name");
  fireEvent.click(screen.getByRole("button", { name: "Add it" }));
  await screen.findByText(/^Nothing was done, because your list was changed in the meantime/);
  const first = server.bodies[TAKE] as { names: { new: { key: string; name: string } }[] };
  expect(first.names[0]?.new.name).toBe("Roe, Ann");
  // The same try once more has the same key, so that nothing is made twice.
  server.routes[TAKE] = took;
  press("Close");
  press("Add 1 name");
  fireEvent.click(screen.getByRole("button", { name: "Add it" }));
  await screen.findByText(/^1 new name in your list/);
  expect(server.bodies[TAKE]).toEqual(first);
});

test("with nothing chosen there is nothing to make", async () => {
  const server = await open(marks(mortar));
  await row("Mortar");
  press("Add the names");
  await screen.findByText("Choose first what at least one name is.");
  expect(server.count(TAKE)).toBe(0);
});

test("without a file, or without a mark in it, it says so", async () => {
  await open(marks(), []);
  await screen.findByText(/^No Word file is in the book/);
});

test("a file without marks", async () => {
  await open(marks());
  await screen.findByText("There is no mark for the index in “My book.docx”.");
});

test("of several files the newest is shown first", async () => {
  const server = await open(marks(mortar), [file, { id: 3, file_name: "Old.docx" }]);
  await row("Mortar");
  server.routes["GET /imports/3/index-marks"] = { ...marks(ruth), id: 3 };
  fireEvent.change(screen.getByLabelText("Word file"), { target: { value: "3" } });
  await row("Avery, Ruth");
  expect(screen.queryByRole("heading", { level: 3, name: "Mortar" })).toBeNull();
});

test("if it cannot be read, it can be tried again", async () => {
  const server = await open({ status: 503, error: "busy" });
  await screen.findByRole("button", { name: "Try again" });
  server.routes[READ] = marks(mortar);
  press("Try again");
  await row("Mortar");
});

test("a contributor has no such page", async () => {
  history.replaceState(null, "", "/people/index-marks");
  fakeServer({ "GET /me": { ...me, role: "contributor" }, ...subjectsModel(some).routes });
  render(<App origin={site.public_origin} site={site} />);
  await waitFor(() => {
    expect(screen.queryByRole("heading", { level: 1, name: "Index marks from Word" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
  });
});
