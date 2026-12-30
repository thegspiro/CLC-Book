import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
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

let numbers = 0;
const place = (words: string, more: Partial<MarkedPlace> = {}): MarkedPlace => ({
  ...{ number: ++numbers, by_word: false, differs: [] },
  ...{ sub: "", before: "Then ", words, after: " came.", was_in: "A rented hall", why: null },
  piece: { id: 11, title: "A rented hall", chapter: 1 },
  ...{ where: "text", heading_id: "gathering000", note_id: null, block: 3 },
  ...{ start: 5, end: 5 + words.length, tagged: [] },
  ...more,
});
const lost = (why: MarkedPlace["why"]) =>
  place("Ruth", { ...{ why, piece: null, where: null, heading_id: null, block: null } });
const name = (called: string, more: Partial<MarkedName> = {}): MarkedName => ({
  ...{ name: called, places: [place(called)], sees: [], lost: [], also: [] },
  ...{ subject_ids: [], is_sure: false, kin: [] },
  ...more,
});
const marks = (...names: MarkedName[]): IndexMarks => ({
  ...file,
  ...{ names, open: [], tells_passages: true },
});
const ruth = name("Avery, Ruth", {
  places: [place("Ruth Avery"), place("Ruth", { sub: "youth" }), lost("gone")],
  sees: ["Ruthie"],
});
const known = name("Avery, Thomas", { subject_ids: [thomas.id], is_sure: true });
const mortar = name("Mortar");

beforeEach(forgetChoices);
afterEach(() => {
  vi.useRealTimers();
});

type Routes = Parameters<typeof fakeServer>[0];
async function open(answer: Routes[string], imports: object[] = [file], more: Routes = {}) {
  history.replaceState(null, "", "/people/index-marks");
  const { routes } = subjectsModel(some);
  const server = fakeServer({
    ...{ "GET /me": me, "GET /outline": sample(), ...routes },
    ...{ [LIST]: { imports }, [READ]: answer, ...more },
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
const took = { records: 1, pointers: 1, unpointed: 0, tags: 3, full: 0, outline };

test("a name with a comma is taken for a person, one from the list for that, others are asked", async () => {
  await open(marks(ruth, known, mortar));
  expect(await shown("Avery, Ruth")).toBe("New person");
  expect(await shown("Avery, Thomas")).toBe("“Avery, Thomas”, a person in your list");
  expect(await shown("Mortar")).toBe("Nothing for now");
  const about = await row("Avery, Ruth");
  about.getByText("3 places in the file");
  about.getByText("Subheading: “youth”");
  about.getByText(/^“Ruthie” leads to it\. It becomes another name, with a pointer/);
  about.getByText("1 place is left out. Show the places to see why.");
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
    "“Avery, Ruth” (proposed)",
    "“Mortar”",
    "“Avery, Thomas” → “Avery, Thomas” in your list (proposed)",
    "4 tags in the chapters",
    "1 other name, with its pointer in the index",
  ]);
  expect(ask.getAllByRole("heading", { level: 3 }).map((one) => one.textContent)).toEqual([
    ...["New people", "New subjects", "Already in your list", "What they get"],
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
      ...{ name: "Avery, Ruth", seen: [], without: [] },
      new: { key, kind: "person", thing: null, name: "Avery, Ruth", ...empty },
    },
    { name: "Avery, Thomas", subject_id: thomas.id, without: [] },
    {
      ...{ name: "Mortar", seen: [], without: [] },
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

const tagged = (words: string, id: number) => place(words, { tagged: [id] });
const button = (called: string | RegExp) => screen.getByRole("button", { name: called });
const said = (about: Awaited<ReturnType<typeof row>>, words: string | RegExp) =>
  about.getByText(words);

test("what is proposed says so until somebody chooses", async () => {
  await open(marks(name("Springfield, Ohio"), known, mortar));
  const proposal = /^This is a proposal/;
  said(await row("Springfield, Ohio"), proposal);
  said(await row("Avery, Thomas"), proposal);
  expect((await row("Mortar")).queryByText(proposal)).toBeNull();
  await choose("Springfield, Ohio", "place");
  expect((await row("Springfield, Ohio")).queryByText(proposal)).toBeNull();
  press("Add 2 names");
  const ask = within(screen.getByRole("dialog"));
  expect(ask.getAllByRole("listitem")[0]?.textContent).toBe("“Springfield, Ohio”");
  ask.getByRole("heading", { level: 3, name: "New places" });
});

test("a record that has a tag on the same words is offered, and nothing is done by that", async () => {
  await open(
    marks(name("ordination", { places: [tagged("Avery", thomas.id)], subject_ids: [thomas.id] })),
  );
  await screen.findByText("1 name to look at");
  expect(await shown("ordination")).toBe("Nothing for now");
});

test("a name that has some of its tags is not proposed again", async () => {
  const some = [tagged("Thomas Avery", thomas.id), place("Thomas"), place("Avery"), lost("gone")];
  await open(marks({ ...known, places: some, sees: ["Brother Avery"] }));
  const about = await row("Avery, Thomas");
  said(about, "“Brother Avery” is another name of it, with a pointer in the index.");
  fireEvent.click(about.getByRole("button", { name: /^Show the places/ }));
  expect(about.getAllByText(/It has its tag/)).toHaveLength(1);
  expect(await shown("Avery, Thomas")).toBe("Nothing for now");
  said(about, "“Avery, Thomas” is in your list. 2 of 3 places have no tag for it.");
  button("Add the names");
});

test("nor is one whose pointer was switched off, or with another subheading", async () => {
  await open(
    marks(
      { ...known, sees: ["Tom"] },
      name("Šimek, Zoë", {
        ...{ subject_ids: [zoe.id], is_sure: true },
        places: [place("Zoë", { differs: [zoe.id] })],
      }),
      // This is as it is after an undo: the pointer stays with the record.
      name("Avery, T.", { ...known, name: "Avery, T.", sees: ["Brother Avery"] }),
    ),
  );
  expect(await shown("Avery, Thomas")).toBe("Nothing for now");
  said(await row("Avery, Thomas"), /“Tom” has no pointer to it\.$/);
  expect(await shown("Šimek, Zoë")).toBe("Nothing for now");
  expect(await shown("Avery, T.")).toBe("“Avery, Thomas”, a person in your list");
});

test("single places can be left out, as is one with another subheading", async () => {
  const [one, two] = [
    place("Thomas Avery"),
    place("Avery", { sub: "youth", differs: [thomas.id] }),
  ];
  const server = await open(marks({ ...known, places: [one, two, lost("gone")] }));
  await choose("Avery, Thomas", `is ${thomas.id}`);
  const about = await row("Avery, Thomas");
  fireEvent.click(about.getByRole("button", { name: /^Show the places/ }));
  said(about, /It has a tag with another subheading/);
  const ticks = about.getAllByRole<HTMLInputElement>("checkbox");
  expect(ticks.map(({ checked }) => checked)).toEqual([true, false]);
  for (const tick of ticks) fireEvent.click(tick);
  press("Add 1 name");
  within(screen.getByRole("dialog")).getByText("1 tag in the chapters");
  server.routes[TAKE] = took;
  fireEvent.click(button("Add it"));
  await screen.findByText(/^1 new name in your list/);
  expect(server.bodies[TAKE]).toEqual({
    names: [{ name: "Avery, Thomas", subject_id: thomas.id, without: [one.number] }],
  });
});

test("others with the same last name are in a group of their own", async () => {
  await open(marks(name("Avery, Thomas B.", { kin: [thomas.id] })));
  expect(await shown("Avery, Thomas B.")).toBe("New person");
  const group = (await select("Avery, Thomas B.")).querySelector("optgroup");
  expect(group?.label).toBe("Others with this last name");
  expect(group?.textContent).toBe("“Avery, Thomas”, a person in your list");
  await choose("Avery, Thomas B.", `is ${thomas.id}`);
  press("Add 1 name");
  within(screen.getByRole("dialog")).getByText("“Avery, Thomas B.” → “Avery, Thomas” in your list");
});

test("a name that somebody said is another one is done with that", async () => {
  const other = name("Avery, Thomas B.", { kin: [thomas.id] });
  const server = await open(marks(other));
  await choose(other.name, `is ${thomas.id}`);
  press("Add 1 name");
  server.routes[TAKE] = { ...took, records: 0 };
  server.routes[READ] = marks({
    ...{ ...other, places: [tagged("Avery", thomas.id)], subject_ids: [thomas.id], kin: [] },
  });
  fireEvent.click(button("Add it"));
  await screen.findByText("Every name in this file is done.");
});

test("of two with the same name, one with all the tags is enough", async () => {
  const both = { subject_ids: [thomas.id, zoe.id], is_sure: true };
  await open(marks(name("Avery", { ...both, places: [tagged("Avery", zoe.id)] })));
  await screen.findByText("Every name in this file is done.");
  press(/^Done/);
  expect(screen.getByRole("link", { name: "Avery" }).getAttribute("href")).toBe(
    `/people/${zoe.id}`,
  );
});

test("what is not as one may expect it is said in the row", async () => {
  const found = { piece: { id: 11, title: "A rented hall", chapter: 1 }, where: "text" } as const;
  await open(
    marks({
      ...{ ...ruth, also: ["Avery, Thomas"] },
      places: [
        place("sang", { by_word: true }),
        place("Avery", { why: "other" }),
        place("They", { ...found, why: "passage" }),
        lost("gone"),
      ],
    }),
  );
  const about = await row("Avery, Ruth");
  said(about, "1 place gets its tag on the word before the mark, as the name is not there.");
  said(about, "It also leads to “Avery, Thomas” in Word. That is left out.");
  fireEvent.click(about.getByRole("button", { name: /^Show the places/ }));
  said(about, /Only a part of another name is there/);
  said(about, /A passage begins here/);
  said(about, /If it had its tag before that, it still has it\./);
  expect(about.getAllByRole("link")).toHaveLength(3);
});

test("a file that was read before passages were told apart says so", async () => {
  const words = /^This file was read before marks for a passage were told from marks for one place/;
  const server = await open({ ...marks(ruth), tells_passages: false }, [file, { ...file, id: 3 }]);
  await screen.findByText(words);
  server.routes["GET /imports/3/index-marks"] = { ...marks(ruth), id: 3 };
  fireEvent.change(screen.getByLabelText("Word file"), { target: { value: "3" } });
  await waitFor(() => {
    expect(screen.queryByText(words)).toBeNull();
  });
  await row("Avery, Ruth");
});

test("a pointer that does not fit is told", async () => {
  const server = await open(marks(ruth));
  await row("Avery, Ruth");
  press("Add 1 name");
  server.routes[TAKE] = { ...took, pointers: 0, unpointed: 1 };
  fireEvent.click(button("Add it"));
  await screen.findByText(/1 other name was left out, because a record has room for 50/);
});

test("after an undo a name that was new is the one in the list, and not new again", async () => {
  const server = await open(marks(name("Ann Roe")));
  await choose("Ann Roe", "person");
  press("Add 1 name");
  const ann = subject("Roe, Ann");
  server.routes["GET /subjects"] = { subjects: [...some, ann] };
  server.routes[TAKE] = took;
  server.routes[READ] = marks(name("Ann Roe", { subject_ids: [ann.id], is_sure: true }));
  fireEvent.click(button("Add it"));
  await screen.findByText(/^1 new name in your list/);
  await waitFor(async () => {
    expect(await shown("Ann Roe")).toBe("“Roe, Ann”, a person in your list");
  });
});

test("if a later look fails, the names stay on the page", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  const hall = { id: 11, title: "A rented hall", chapter: 1, mine: true };
  const server = await open({ ...marks(ruth), open: [hall] });
  await row("Avery, Ruth");
  server.routes[READ] = { status: 503, error: "busy" };
  await act(() => vi.advanceTimersByTimeAsync(2_500));
  await screen.findByRole("button", { name: "Try again" });
  await row("Avery, Ruth");
  // It goes on looking by itself.
  server.routes[READ] = marks(ruth);
  await act(() => vi.advanceTimersByTimeAsync(16_000));
  await waitFor(() => {
    expect(screen.queryByText(/open for writing/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
  await row("Avery, Ruth");
});

test("what is read after a change counts, and not a look that began before it", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  const hall = { id: 11, title: "A rented hall", chapter: 1, mine: true };
  const before = { ...marks(ruth, mortar), open: [hall] };
  const server = await open(before);
  await row("Avery, Ruth");
  press("Add 1 name");
  let answer: (value: object) => void = () => undefined;
  const slow = new Promise<object>((done) => (answer = done));
  server.routes[READ] = () => slow;
  await act(() => vi.advanceTimersByTimeAsync(2_500));
  server.routes[TAKE] = took;
  server.routes[READ] = marks(mortar);
  fireEvent.click(button("Add it"));
  await screen.findByText(/^1 new name in your list/);
  await screen.findByText("1 name to look at");
  await act(async () => {
    answer(before);
    await slow;
    await vi.advanceTimersByTimeAsync(50);
  });
  screen.getByText("1 name to look at");
});

test("the question names what was asked, also if the marks are read again meanwhile", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  const hall = { id: 11, title: "A rented hall", chapter: 1, mine: true };
  const server = await open({ ...marks(ruth, name("Roe, Ann")), open: [hall] });
  await row("Avery, Ruth");
  press("Add 2 names");
  server.routes[READ] = marks(name("Roe, Ann"));
  await act(() => vi.advanceTimersByTimeAsync(2_500));
  await waitFor(() => {
    expect(screen.queryByText(/open for writing/)).toBeNull();
  });
  const items = within(screen.getByRole("dialog")).getAllByRole("listitem");
  expect(items.slice(0, 3).map((one) => one.textContent)).toEqual([
    ...["“Avery, Ruth” (proposed)", "“Roe, Ann” (proposed)", "3 tags in the chapters"],
  ]);
});

const FIRST =
  /^Do this before you accept suggested changes\. Afterward some places cannot be found\.$/;
const suggesting = (id: number, suggestions: number) => ({
  pieces: [{ id, revision: 1, marks: [], suggestions }],
});
test.each([
  ["in one of its chapters", suggesting(11, 3), true],
  ["only in another chapter", suggesting(12, 3), false],
  ["none any more", suggesting(11, 0), false],
  ["not known", { error: "unavailable", status: 503 }, false],
])("while there are suggested changes, the marks come first: %s", async (_, answer, isSaid) => {
  await open(marks(ruth, known), [file], { "GET /outline/marks": answer });
  await row("Avery, Ruth");
  expect(screen.queryByText(FIRST) !== null).toBe(isSaid);
});

test("once every name is done nothing is said of suggested changes", async () => {
  const done = { ...known, places: known.places.map((one) => ({ ...one, tagged: [thomas.id] })) };
  await open(marks(done), [file], { "GET /outline/marks": suggesting(11, 3) });
  await screen.findByText("Every name in this file is done.");
  expect(screen.queryByText(FIRST)).toBeNull();
});
