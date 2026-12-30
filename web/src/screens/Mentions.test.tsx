import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { App } from "../App";
import type { Mention, Mentions, PieceMentions } from "../mentions/types";
import { gone, some, subject, subjectsModel, thomas, tommy } from "../subjects/sample";
import { fakeServer, me } from "../testing";
import { sample } from "../writing/sample";

const site = { public_origin: "https://book.example.org" };
const FIND = "POST /mentions/find";
const TAG = "POST /mentions/tag";
const NO = "POST /mentions/refuse";
const AGAIN = "POST /mentions/unrefuse";
const UNDO = "POST /outline/undo";

const ruth = subject("Avery, Ruth");

const mention = (line: number, words: string, ids: number[], more: Partial<Mention> = {}) => ({
  ...{ line, words, subject_ids: ids, start: 5, end: 5 + words.length, block: line - 1 },
  ...{ where: "text" as const, heading_id: "gathering000", heading: "The first gathering" },
  ...{ note_id: null, before: "Then ", after: ` came ${line}.`, key: `${line}`.padStart(64, "0") },
  ...more,
});
const inPiece = (id: number, title: string, mentions: Mention[], state = `s${id}`) => ({
  ...{ id, place: "body" as const, title, chapter: id - 10, state },
  ...{ count: mentions.length, mentions },
});
const found = (...pieces: PieceMentions[]): Mentions => {
  const total = pieces.reduce((sum, { count }) => sum + count, 0);
  const rest = { waiting: 0, open: [] };
  return { total, shown: total, pieces: pieces.filter(({ count }) => count > 0), ...rest };
};
const first = mention(1, "Thomas Avery", [thomas.id]);
const both = mention(3, "Avery", [thomas.id, ruth.id]);
const note = mention(2, "Tom", [thomas.id], {
  ...{ where: "footnote", note_id: "note00000000", block: null },
});
const list = found(
  inPiece(11, "A rented hall", [first, both]),
  inPiece(12, "Breaking ground", [note]),
);
const tagged = (id = 9) => ({ ...sample(), can_undo: { id, code: "tag" } });

async function open(answer: Parameters<typeof fakeServer>[0][string] = list, of?: number) {
  history.replaceState(null, "", `/people/mentions${of === undefined ? "" : `?of=${of}`}`);
  const { routes } = subjectsModel([...some, ruth]);
  const server = fakeServer({
    ...{ "GET /me": me, "GET /outline": sample(), ...routes, [FIND]: answer },
    ...{ [NO]: null, [AGAIN]: null },
  });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 1, name: /^Find mentions/ });
  return server;
}
const rows = () => [...document.querySelectorAll("[data-place]")].map((row) => row.textContent);
const at = (index: number) => {
  const row = document.querySelectorAll<HTMLElement>(".mention")[index];
  if (row === undefined) throw new Error("no such place");
  return within(row);
};
const press = (name: string | RegExp, index?: number) =>
  fireEvent.click((index === undefined ? screen : at(index)).getByRole("button", { name }));
const focused = () =>
  (document.activeElement as HTMLElement).dataset.answer?.split(".").slice(0, 2).join(".");

test("each place is shown with its sentence, whom it can be, and a way to it", async () => {
  const server = await open();
  await screen.findByText("3 places in 2 chapters");
  expect(server.bodies[FIND]).toEqual({ subject_id: null, refused: false });
  expect(rows()).toEqual([
    "Then Thomas Avery came 1.The first gathering",
    "Then Avery came 3.The first gathering",
    "Then Tom came 2.The first gathering · In a footnote",
  ]);
  const links = [...document.querySelectorAll("[data-place]")].map((a) => a.getAttribute("href"));
  expect(links).toEqual([
    ...["/write/11#gathering000", "/write/11#gathering000", "/write/12#note00000000"],
  ]);
  expect(
    at(0)
      .getAllByRole("button")
      .map((one) => one.textContent),
  ).toEqual([...["Yes, it is Avery, Thomas", "No"]]);
  expect(
    at(1)
      .getAllByRole("button")
      .map((one) => one.textContent),
  ).toEqual([...["Yes, it is Avery, Thomas", "Yes, it is Avery, Ruth", "No, none of these"]]);
});

test("a yes tags the place, and the focus goes on to the next", async () => {
  const server = await open();
  await screen.findByText("3 places in 2 chapters");
  server.routes[TAG] = tagged();
  server.routes[FIND] = found(
    inPiece(11, "A rented hall", [both], "new"),
    inPiece(12, "Breaking ground", [note]),
  );
  const button = at(0).getByRole("button", { name: /^Yes/ });
  button.focus();
  fireEvent.click(button);
  // At once, before the server has answered.
  expect(rows()).toHaveLength(2);
  expect(focused()).toBe("11.3");
  await screen.findByText("“Thomas Avery” is tagged for “Avery, Thomas”.");
  expect(server.bodies[TAG]).toEqual({
    pieces: [
      {
        ...{ piece_id: 11, state: "s11" },
        places: [{ line: 1, start: 5, end: 17, subject_id: thomas.id }],
      },
    ],
  });
  expect(screen.getByText("2 places in 2 chapters")).toBeTruthy();
  expect(focused()).toBe("11.3");
  // The last one leads to the one before it, and with none left it is said so.
  server.routes[FIND] = found(inPiece(11, "A rented hall", [both], "new"));
  press("No", 1);
  expect(focused()).toBe("11.3");
  await screen.findByText("You said no to “Tom”.");
  server.routes[FIND] = found();
  press(/none of these/);
  expect(document.activeElement?.textContent).toBe("There is no place left to ask about.");
  await screen.findByText("You said no to “Avery”.");
  expect(server.bodies[NO]).toEqual({
    places: [thomas.id, ruth.id].map((subject_id) => ({ key: both.key, subject_id })),
  });
});

test("answers given while one is on its way go together, with what the texts are by then", async () => {
  const server = await open();
  await screen.findByText("3 places in 2 chapters");
  let go: (answer: object) => void = () => undefined;
  server.routes[TAG] = () => new Promise<object>((resolve) => (go = resolve));
  press(/^Yes/, 0);
  await waitFor(() => {
    expect(server.count(TAG)).toBe(1);
  });
  press(/^Yes, it is Avery, Ruth/, 0);
  press(/^Yes/, 0);
  expect(rows()).toHaveLength(0);
  server.routes[FIND] = found(
    inPiece(11, "A rented hall", [both], "new"),
    inPiece(12, "Breaking ground", [note]),
  );
  server.routes[TAG] = tagged(10);
  await act(async () => {
    go(tagged(9));
    await Promise.resolve();
  });
  await screen.findByText("2 places are tagged.");
  expect(server.bodies[TAG]).toEqual({
    pieces: [
      {
        ...{ piece_id: 11, state: "new" },
        places: [{ line: 3, start: 5, end: 10, subject_id: ruth.id }],
      },
      {
        ...{ piece_id: 12, state: "s12" },
        places: [{ line: 2, start: 5, end: 8, subject_id: thomas.id }],
      },
    ],
  });
});

test("a place whose words are others by then is not tagged, and that is said", async () => {
  const server = await open();
  await screen.findByText("3 places in 2 chapters");
  const other = { ...both, key: "f".repeat(64) };
  server.routes[TAG] = () => {
    // Pressed while the first is on its way.
    press(/^Yes, it is Avery, Ruth/, 0);
    server.routes[FIND] = found(inPiece(11, "A rented hall", [other], "new"));
    return tagged();
  };
  press(/^Yes/, 0);
  await screen.findByText(/^1 place was not tagged, because the text was changed/);
  expect(server.count(TAG)).toBe(1);
  expect(rows()).toHaveLength(1);
});

test("a yes and a no can each be undone", async () => {
  const server = await open();
  await screen.findByText("3 places in 2 chapters");
  server.routes[TAG] = tagged();
  press(/^Yes/, 0);
  await screen.findByText(/is tagged for/);
  server.routes[UNDO] = sample();
  press("Undo");
  await screen.findByText("That is taken back.");
  expect(server.bodies[UNDO]).toEqual({ step_id: 9 });
  press("No", 0);
  await screen.findByText("You said no to “Thomas Avery”.");
  press("Undo");
  await screen.findByText("That is taken back.");
  expect(server.bodies[AGAIN]).toEqual({
    places: [{ key: first.key, subject_id: thomas.id }],
  });
  expect(server.count(UNDO)).toBe(1);
  expect(rows()).toHaveLength(3);
});

test("an answer that is refused brings the place back, with the reason", async () => {
  const server = await open();
  await screen.findByText("3 places in 2 chapters");
  server.routes[TAG] = { error: "changed_since", status: 409 };
  press(/^Yes/, 0);
  expect(rows()).toHaveLength(2);
  await screen.findByText(/^Nothing was tagged, because some of the text was changed/);
  await waitFor(() => {
    expect(rows()).toHaveLength(3);
  });
  press("Close");
  server.routes[NO] = { error: "busy", status: 503 };
  press("No", 0);
  await screen.findByText("The server is busy. Try again in a moment.");
  await waitFor(() => {
    expect(rows()).toHaveLength(3);
  });
});

test("tags that were changed since stay when a yes is undone, and that is said", async () => {
  const server = await open();
  await screen.findByText("3 places in 2 chapters");
  server.routes[TAG] = tagged();
  press(/^Yes/, 0);
  await screen.findByText(/is tagged for/);
  server.routes[UNDO] = { error: "changed_since", status: 409 };
  press("Undo");
  await screen.findByText(/^The tags were not taken off, because something else was changed/);
  press("Close");
  press(/^Yes/, 0);
  await screen.findByText(/is tagged for/);
  server.routes[UNDO] = { ...sample(), tags_left: 1 };
  press("Undo");
  await screen.findByText("1 tag stays, because it was changed since. Any others are off again.");
});

test("the chapter that somebody else is writing in is named, before and after a yes", async () => {
  const hall = { id: 11, title: "A rented hall", chapter: 1 };
  const server = await open({ ...list, open: [{ ...hall, mine: false }] });
  await screen.findByText(/^Someone else is writing in “A rented hall”\./);
  server.routes[TAG] = { error: "still_writing", piece_id: 11, status: 409 };
  press(/^Yes/, 0);
  await screen.findByText(
    "Nothing was tagged, because someone else is writing in “A rented hall”. Try again when they have paused.",
  );
});

test("an own window that has a chapter open is warned of until it is closed", async () => {
  const one = { id: 11, title: "A rented hall", chapter: 1, mine: true };
  const two = { id: 12, title: "Breaking ground", chapter: 2, mine: true };
  const server = await open({ ...list, open: [one, two] });
  await screen.findByText(/^You have “A rented hall”, “Breaking ground” open for writing/);
  server.routes[FIND] = list;
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => {
    expect(screen.queryByText(/open for writing/)).toBeNull();
  });
  expect(rows()).toHaveLength(3);
});

test("places that wait for a longer name are counted, with a way to all mentions", async () => {
  await open({ ...found(), waiting: 2 }, thomas.id);
  await screen.findByText("There is no place to ask about now for “Avery, Thomas”.");
  expect(screen.getByText(/^2 places wait, because the name there is part of/)).toBeTruthy();
  const link = screen.getByRole("link", { name: "Go to all mentions" });
  expect(link.getAttribute("href")).toBe("/people/mentions");
});

test("those that were said no to can be asked about again", async () => {
  const server = await open((body: unknown) =>
    (body as { refused: boolean }).refused
      ? found(inPiece(11, "A rented hall", [both]))
      : found(inPiece(12, "Breaking ground", [note])),
  );
  await screen.findByText("1 place in 1 chapter");
  fireEvent.click(screen.getByLabelText("Show those that were said no to"));
  await waitFor(() => {
    expect(rows()).toEqual(["Then Avery came 3.The first gathering"]);
  });
  expect(screen.queryByRole("button", { name: /^Yes/ })).toBeNull();
  server.routes[FIND] = found();
  press("Ask me again");
  await screen.findByText("“Avery” will be asked about again.");
  expect(server.bodies[AGAIN]).toEqual({
    places: [thomas.id, ruth.id].map((subject_id) => ({ key: both.key, subject_id })),
  });
  expect(screen.getByText("There is no place that was said no to.")).toBeTruthy();
});

test("for one record all places of one name can be answered at once, after a question", async () => {
  const again = mention(4, "AVERY", [thomas.id]);
  const server = await open(
    found(
      inPiece(11, "A rented hall", [first, both]),
      inPiece(12, "Breaking ground", [note, again]),
    ),
    thomas.id,
  );
  await screen.findByText("4 places in 2 chapters");
  expect(server.bodies[FIND]).toEqual({ subject_id: thomas.id, refused: false });
  // Who else it could be is said, and a no is only about this one.
  expect(at(1).getByText("It could also be “Avery, Ruth”.")).toBeTruthy();
  expect(at(1).getAllByRole("button")).toHaveLength(2);
  expect(screen.queryByRole("button", { name: /^Yes to all/ })).toBeNull();
  const names = screen.getByLabelText<HTMLSelectElement>("Only this name");
  expect([...names.options].map((one) => one.text)).toEqual([
    ...["All of its names", "Avery (2 places)", "Thomas Avery (1 place)", "Tom (1 place)"],
  ]);
  fireEvent.change(names, { target: { value: "avery" } });
  expect(screen.getByText("2 of 4 places")).toBeTruthy();
  expect(rows()).toHaveLength(2);
  press("Yes to all 2 places with “Avery”");
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(/^Some of them could also be “Avery, Ruth”\./)).toBeTruthy();
  expect(server.count(TAG)).toBe(0);
  server.routes[TAG] = tagged();
  server.routes[FIND] = found(
    inPiece(11, "A rented hall", [first]),
    inPiece(12, "Breaking ground", [note]),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Tag 2 places" }));
  await screen.findByText("2 places are tagged.");
  expect(server.bodies[TAG]).toEqual({
    pieces: [
      {
        ...{ piece_id: 11, state: "s11" },
        places: [{ line: 3, start: 5, end: 10, subject_id: thomas.id }],
      },
      {
        ...{ piece_id: 12, state: "s12" },
        places: [{ line: 4, start: 5, end: 10, subject_id: thomas.id }],
      },
    ],
  });
  // The other names are there again.
  expect(rows()).toHaveLength(2);
});

test("the question for all places closes with a word if they are others by then", async () => {
  const again = mention(4, "Avery", [thomas.id]);
  const hall = { id: 11, title: "A rented hall", chapter: 1, mine: true };
  const all = { ...found(inPiece(11, "A rented hall", [both, again])), open: [hall] };
  const server = await open(all, thomas.id);
  await screen.findByText("2 places in 1 chapter");
  press("Yes to all 2 places with “Avery”");
  // Read again, and the same.
  server.routes[FIND] = { ...all, open: [] };
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => {
    expect(screen.queryByText(/open for writing/)).toBeNull();
  });
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));

  server.routes[FIND] = all;
  press("No", 0);
  await screen.findByText(/open for writing/);
  press("Yes to all 2 places with “Avery”");
  const other = mention(5, "Avery", [thomas.id]);
  server.routes[FIND] = found(inPiece(11, "A rented hall", [both, again, other]));
  fireEvent(document, new Event("visibilitychange"));
  await screen.findByText(/^Nothing was tagged yet, because the places with “Avery” have changed/);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(server.count(TAG)).toBe(0);
  expect(rows()).toHaveLength(3);
});

test("a merged record leads to the one that took it up, and a removed one is not looked for", async () => {
  const server = await open(list, tommy.id);
  await screen.findByText("3 places in 2 chapters");
  expect(server.bodies[FIND]).toEqual({ subject_id: thomas.id, refused: false });
  const back = screen.getByRole("link", { name: "Back to “Avery, Thomas”" });
  expect(back.getAttribute("href")).toBe(`/people/${thomas.id}`);
  cleanup();
  const none = await open(list, gone.id);
  expect(screen.getByText(/^This was removed from the list/)).toBeTruthy();
  expect(none.count(FIND)).toBe(0);
});

test("too many places are shown in part, and none left is said", async () => {
  const server = await open({ ...list, total: 900 });
  await screen.findByText(
    "900 places. These are the first 3. More come once you have answered them.",
  );
  server.routes[FIND] = found();
  press("No", 0);
  await screen.findByText("There is no place left to ask about.");
});

test("a list that cannot be read can be asked for again", async () => {
  const server = await open({ error: "busy", status: 503 });
  await screen.findByRole("alert");
  server.routes[FIND] = list;
  press("Try again");
  await screen.findByText("3 places in 2 chapters");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the lists of people and one of them lead there", async () => {
  await open();
  fireEvent.click(screen.getByRole("link", { name: "All people and places" }));
  const link = await screen.findByRole("link", { name: "Find mentions" });
  expect(link.getAttribute("href")).toBe("/people/mentions");
  fireEvent.click(screen.getByRole("link", { name: "Avery, Thomas" }));
  await screen.findByRole("heading", { level: 1, name: "Avery, Thomas" });
  expect(screen.getByRole("link", { name: "Find mentions" }).getAttribute("href")).toBe(
    `/people/mentions?of=${thomas.id}`,
  );
});

test("a reviewer has no such page", async () => {
  history.replaceState(null, "", "/people/mentions");
  fakeServer({ "GET /me": { ...me, role: "reviewer" }, "GET /outline": sample() });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 1 });
  expect(screen.queryByText("Find mentions")).toBeNull();
});
