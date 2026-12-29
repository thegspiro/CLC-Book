import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../App";
import { draftsOf, forgetHere } from "../sources/drafts";
import { kinds } from "../sources/kinds";
import { cafe, gone, news, rivers, some, sourcesModel, talk } from "../sources/sample";
import type { Kind, Source } from "../sources/types";
import { fakeServer, me } from "../testing";
import { browser } from "../writing/browser";

const site = { public_origin: "https://book.example.org" };

const formatter = vi.hoisted(() => ({ fails: false }));
vi.mock("../sources/formatter", async (original) => {
  const real = await original<typeof import("../sources/formatter")>();
  return {
    ...real,
    useFormatter: (edition: "18" | "17") => {
      const found = real.useFormatter(edition);
      return formatter.fails ? { ...found, formatter: "failed" } : found;
    },
  };
});

beforeEach(() => {
  formatter.fails = false;
  forgetHere();
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function open(at: number | "new", start: Source[] = some, who: object = me) {
  history.replaceState(null, "", `/sources/${at}`);
  const model = sourcesModel(start);
  const server = fakeServer({ "GET /me": who, "POST /auth/sign-out": null, ...model.routes });
  // As a reload does, with what the model has by then.
  const show = () => render(<App origin={site.public_origin} site={site} />);
  const view = show();
  await screen.findByRole("heading", { level: 1 });
  await screen.findByRole("heading", { name: "How it is printed" });
  return {
    ...{ ...model, server, unmount: view.unmount },
    reload: async () => {
      view.unmount();
      show();
      await screen.findByRole("heading", { name: "How it is printed" });
    },
  };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const type = (label: string | RegExp, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};
const value = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value;
const printed = () => screen.getByRole("region", { name: "How it is printed" }).textContent;
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const title = "Title of the book";
const isSaved = () => screen.findByText("All changes saved");

test("a new source is made with its kind, names, and date, and is then on its own page", async () => {
  const { server, now } = await open("new");
  expect(printed()).toContain("as you fill in the form");
  type(title, " Mud ");
  type("First name", "Ann");
  type("Last name", "Doe");
  click(/^Add another name under Author/);
  const second = screen.getByRole("group", { name: "Author, 2 of 2" });
  expect(second.contains(document.activeElement)).toBe(true);
  fireEvent.click(within(second).getByLabelText("A church or group"));
  type("Name of the church or group", "Example Church");
  type("Year", "about 1987");
  await screen.findByText("Read as about 1987");
  await waitFor(() => {
    expect(printed()).toContain("Ann Doe and Example Church, Mud");
  });
  click("Save");
  await isSaved();
  expect(server.bodies["POST /sources"]).toEqual({
    key: expect.stringMatching(/^[a-z0-9]{12}$/) as string,
    kind: "book",
    fields: {
      title: "Mud",
      author: [{ given: "Ann", family: "Doe" }, { literal: "Example Church" }],
      issued: { "date-parts": [[1987]], circa: true },
    },
    ...{ note: "", always_listed: false },
  });
  expect(location.pathname).toBe(`/sources/${now.sources.at(-1)?.id}`);
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Mud");
  expect(draftsOf("a")).toEqual([]);
});

test("names move up and are removed, and the focus stays with them", async () => {
  await open(rivers.id);
  click("Move up Bo Roe");
  const first = () => {
    const [row] = document.querySelectorAll<HTMLElement>('[data-field="author"] .source-name');
    if (row === undefined) throw new Error("no name");
    return row;
  };
  await waitFor(() => {
    expect(first().contains(document.activeElement)).toBe(true);
  });
  expect(within(first()).getByLabelText("Last name")).toHaveProperty("value", "Roe");
  click("Remove Bo Roe");
  expect(within(first()).getByLabelText("Last name")).toHaveProperty("value", "Doe");
  expect(screen.queryByRole("button", { name: /^Remove ./ })).toBeNull();
});

test.each(Object.entries(kinds))("the form of %s has its fields in order", async (kind, look) => {
  await open("new", []);
  fireEvent.change(screen.getByLabelText("Kind of source"), { target: { value: kind } });
  click("More");
  const shown = [...document.querySelectorAll(".source-fields [data-field]")].map((one) =>
    one.getAttribute("data-field"),
  );
  expect(shown).toEqual([...look.fields, ...look.more].map(({ field }) => field));
  for (const { label } of look.fields) expect(screen.getAllByText(label).length).toBeGreaterThan(0);
});

test("changing the kind and back loses nothing, and says what is kept meanwhile", async () => {
  await open(talk.id);
  const choose = (kind: Kind) => {
    fireEvent.change(screen.getByLabelText("Kind of source"), { target: { value: kind } });
  };
  choose("book");
  const kept = screen.getByRole("region", { name: "Also kept" });
  expect(kept.textContent).toContain("InterviewerAnn Doe");
  expect(kept.textContent).toContain("not printed");
  click("Take out Interviewer");
  expect(screen.queryByRole("region", { name: "Also kept" })).toBeNull();
  click("Discard changes");
  choose("book");
  choose("interview");
  expect(screen.queryByRole("region", { name: "Also kept" })).toBeNull();
  expect(screen.getByText("All changes saved")).toBeTruthy();
});

test("a date is read back as it was understood", async () => {
  await open(news.id);
  type("Date of the issue", "6/7/1987");
  expect(await screen.findByText("Read as June 7, 1987")).toBeTruthy();
  type("Date of the issue", "sometime in the war");
  expect(screen.getByText(/printed as you typed it/)).toBeTruthy();
  type("Date of the issue", "");
  expect(screen.getByText(/^Such as June 14, 1987/)).toBeTruthy();
});

test("the preview follows the typing", async () => {
  await open(rivers.id);
  const book = "Ann Doe and Bo Roe, A History of Rivers (Example Press, 1987).";
  await waitFor(() => {
    expect(printed()).toContain(book);
  });
  expect(printed()).toContain("Doe and Roe, A History of Rivers.");
  expect(printed()).toContain("Doe, Ann, and Bo Roe. A History of Rivers. Example Press, 1987.");
  const italic = document.querySelector(".source-print i");
  expect(italic?.textContent).toBe("A History of Rivers");
  type(title, "Rivers <i> & Mud");
  await waitFor(() => {
    expect(printed()).toContain("Bo Roe, Rivers <i> & Mud (Example Press");
  });
});

test("what Chicago leaves out is explained, with what changes that", async () => {
  await open(talk.id);
  await screen.findByText(/Not listed\./);
  expect(printed()).toMatch(/fill in .*“Web address”.*“Where it is kept”, or tick/);
  fireEvent.click(screen.getByLabelText("List it even if it is not cited"));
  await waitFor(() => {
    expect(printed()).toContain("Moe, Eve. Interview by Ann Doe");
  });
});

test("without the formatter the form still works", async () => {
  formatter.fails = true;
  const { now } = await open(news.id);
  expect(printed()).toContain("The preview could not be loaded");
  type("Name of the magazine or newsletter", "Stream News");
  type("Date of the issue", "May 1978");
  click("Save");
  await isSaved();
  expect(now.sources.find(({ id }) => id === news.id)?.fields).toEqual({
    ...{ "container-title": "Stream News", issued: { "date-parts": [[1978, 5]] } },
  });
});

test("nothing to find it by, or a bad address, is not sent, and nothing typed is lost", async () => {
  const { server } = await open("new");
  type("Publisher", "Example Press");
  click("Save");
  expect(screen.getByRole("alert").textContent).toContain("not enough to find it by");
  type(title, "Mud");
  click("More");
  type("Web address", "ask Ann");
  click("Save");
  expect(screen.getByRole("alert").textContent).toContain("begins with https://");
  expect(document.activeElement).toBe(screen.getByLabelText("Web address"));
  expect(server.count("POST /sources")).toBe(0);
  type("Web address", "www.example.org");
  fireEvent.blur(screen.getByLabelText("Web address"));
  expect(value("Web address")).toBe("https://www.example.org");
});

test("a refused save leaves the form as it was", async () => {
  const { server } = await open(rivers.id);
  server.routes[`PUT /sources/${rivers.id}`] = { status: 422, error: "bad_source" };
  type(title, "Mud");
  click("Save");
  await screen.findByRole("alert");
  expect(value(title)).toBe("Mud");
  expect(screen.getByText("Not saved yet")).toBeTruthy();
});

test("what is not saved is there after a reload, and can be thrown away and brought back", async () => {
  const { reload, server } = await open(rivers.id);
  type(title, "Mud");
  type("Notes to yourself", "Look again");
  await reload();
  expect(value(title)).toBe("Mud");
  expect(screen.getByText("Not saved yet")).toBeTruthy();
  click("Discard changes");
  expect(value(title)).toBe("A History of Rivers");
  expect(draftsOf("a")).toEqual([]);
  click("Bring mine back");
  expect(value("Notes to yourself")).toBe("Look again");
  click("Save");
  await isSaved();
  expect(server.bodies[`PUT /sources/${rivers.id}`]).toMatchObject({
    revision: 1,
    note: "Look again",
  });
});

test("typing it back to what is saved leaves nothing to save, and takes no spaces away", async () => {
  await open(rivers.id);
  type(title, "A History of Rivers ");
  expect(value(title)).toBe("A History of Rivers ");
  expect(screen.getByText("All changes saved")).toBeTruthy();
  expect(draftsOf("a")).toEqual([]);
});

test("signing out asks first", async () => {
  const { server } = await open(rivers.id);
  type(title, "Mud");
  click("Sign out");
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(/This browser keeps it/)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Stay here" }));
  expect(server.count("POST /auth/sign-out")).toBe(0);
  click("Discard changes");
  click("Sign out");
  await screen.findByRole("heading", { name: "Sign in" });
});

test("in a browser that keeps nothing, it says so and asks before the window closes", async () => {
  await open(rivers.id);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  type(title, "Mud");
  expect(screen.getByText(/cannot keep it/)).toBeTruthy();
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
});

/** Saves another title in another window, while one is typed here. */
async function both() {
  const all = await open(rivers.id);
  type(title, "Mine");
  all.save(rivers.id, { ...rivers, fields: { ...rivers.fields, title: "Theirs" } });
  click("Save");
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText("Yours:").parentElement?.textContent).toBe("Yours: Mine");
  expect(dialog.getByText("The other:").parentElement?.textContent).toBe("The other: Theirs");
  return { ...all, dialog };
}
const titleNow = (sources: Source[]) => sources.find(({ id }) => id === rivers.id)?.fields.title;

test("changed in two places: mine is kept", async () => {
  const { dialog, now } = await both();
  fireEvent.click(dialog.getByRole("button", { name: "Keep mine" }));
  await isSaved();
  expect(titleNow(now.sources)).toBe("Mine");
  expect(now.versions.get(rivers.id)?.[0]?.fields.title).toBe("Theirs");
});

test("changed in two places: the other is taken, and mine can come back", async () => {
  const { dialog, now } = await both();
  fireEvent.click(dialog.getByRole("button", { name: "Take the other" }));
  expect(value(title)).toBe("Theirs");
  expect(titleNow(now.sources)).toBe("Theirs");
  click("Bring mine back");
  expect(value(title)).toBe("Mine");
  expect(screen.getByText("It was changed in another place since")).toBeTruthy();
});

test("changed in two places: escape leaves everything as it is", async () => {
  const { now } = await both();
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(value(title)).toBe("Mine");
  expect(titleNow(now.sources)).toBe("Theirs");
  click("Save");
  expect(screen.getByRole("dialog")).toBeTruthy();
});

test("an answer that is lost makes one source, with what is typed at the second save", async () => {
  const { server, now, routes } = await open("new", []);
  const real = routes["POST /sources"] as (body: unknown) => object;
  let answers = false; // it is made, but nobody hears of it
  server.routes["POST /sources"] = (body) => {
    const answer = real(body);
    Object.assign(server.routes, { ...routes, "POST /sources": server.routes["POST /sources"] });
    if (!answers) throw new Error("the connection is gone");
    return answer;
  };
  type(title, "Mud");
  click("Save");
  expect((await screen.findByRole("alert")).textContent).toContain("cannot be reached");
  answers = true;
  type(title, "Mud and Clay");
  click("Save");
  await isSaved();
  expect(now.sources.map(({ fields }) => fields.title)).toEqual(["Mud and Clay"]);
});

test("after signing in again, what was to be saved is saved", async () => {
  const { server, now } = await open(rivers.id);
  const real = server.routes[`PUT /sources/${rivers.id}`];
  server.routes[`PUT /sources/${rivers.id}`] = { status: 401, error: "not_signed_in" };
  type(title, "Mud");
  click("Save");
  await screen.findByRole("dialog", undefined, { timeout: 3000 });
  expect(value(title)).toBe("Mud");
  if (real !== undefined) server.routes[`PUT /sources/${rivers.id}`] = real;
  fireEvent(window, new Event("focus")); // signed in in another window
  await waitFor(() => {
    expect(titleNow(now.sources)).toBe("Mud");
  });
});

test("removing asks nothing, and is undone from the list", async () => {
  const { now } = await open(cafe.id);
  click("Remove");
  await screen.findByRole("heading", { name: "Sources" });
  expect(screen.getByText("“The café that was a chapel” was removed.")).toBeTruthy();
  const isRemoved = () => now.sources.find(({ id }) => id === cafe.id)?.removed;
  expect(isRemoved()).toBe(true);
  click("Undo");
  await waitFor(() => {
    expect(document.activeElement?.textContent).toBe("The café that was a chapel");
  });
  expect(isRemoved()).toBe(false);
});

test("an earlier version is put back by saving it", async () => {
  const { server } = await open(rivers.id);
  type(title, "Mud");
  click("Save");
  await isSaved();
  click("Earlier versions");
  expect(await screen.findByText("A History of Rivers", { selector: "dd" })).toBeTruthy();
  type(title, "Clay");
  expect(screen.queryByRole("button", { name: /^Put back/ })).toBeNull();
  click("Discard changes");
  click(/^Put back/);
  await waitFor(() => {
    expect(value(title)).toBe("A History of Rivers");
  });
  expect(server.bodies[`PUT /sources/${rivers.id}`]).toMatchObject({ revision: 2 });
  expect(screen.getByText(/The source is as it was on/)).toBeTruthy();
});

test("a removed source is only shown, and can be put back", async () => {
  await open(gone.id);
  expect(screen.queryByLabelText("Kind of source")).toBeNull();
  expect(screen.getByText(/This source was removed/)).toBeTruthy();
  click("Put back");
  expect(await screen.findByLabelText("Kind of source")).toBeTruthy();
});

test("a reviewer sees the source and its preview, and nothing to change", async () => {
  await open(rivers.id, some, { ...me, role: "reviewer" });
  await waitFor(() => {
    expect(printed()).toContain("(Example Press, 1987)");
  });
  expect(screen.getByText("Title of the book").nextSibling?.textContent).toBe(
    "A History of Rivers",
  );
  expect(screen.queryByRole("textbox")).toBeNull();
  for (const name of ["Save", "Remove", "Earlier versions"])
    expect(screen.queryByRole("button", { name })).toBeNull();
});

test("a contributor cannot remove", async () => {
  await open(rivers.id, some, { ...me, role: "contributor" });
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  expect(button("Save")).toBeTruthy();
});

test("an address of no source says that nothing is there", async () => {
  history.replaceState(null, "", "/sources/999999");
  fakeServer({ "GET /me": me, ...sourcesModel().routes });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { name: "There is no page here" });
  await settle();
});

/** What this browser keeps of unsaved words, whatever it is kept under. */
const isKeptHere = (words: string) =>
  Object.entries(localStorage).some(
    ([name, text]) => name.includes("source") && `${text}`.includes(words),
  );
const showed = (words: string) => screen.findByText(words, { exact: false });

test("a draft that equals what is saved goes away, and later changes are not behind", async () => {
  const { server, routes, reload } = await open(rivers.id);
  const path = `PUT /sources/${rivers.id}`;
  const real = routes[path] as (body: unknown) => object;
  server.routes[path] = (body) => {
    real(body);
    throw new Error("the connection is gone");
  };
  type(title, "Mud");
  click("Save");
  await showed("cannot be reached");
  server.routes[path] = real;
  await reload();
  await waitFor(() => {
    expect(isKeptHere("Mud")).toBe(false);
  });
  type(title, "Mud and Clay");
  expect(screen.queryByText(/changed in another place/)).toBeNull();
  click("Save");
  await isSaved();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("after a lost answer, Save again is done without a question", async () => {
  const { server, routes } = await open(rivers.id);
  const path = `PUT /sources/${rivers.id}`;
  const real = routes[path] as (body: unknown) => object;
  server.routes[path] = (body) => {
    real(body);
    throw new Error("the connection is gone");
  };
  type(title, "Mud");
  click("Save");
  await showed("cannot be reached");
  server.routes[path] = real;
  click("Save");
  await isSaved();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Save opens the fold with the wrong field, goes to it, and says so in the bar", async () => {
  await open("new");
  type(title, "Mud");
  click("More");
  type("Web address", "ask Ann");
  click("More");
  expect(screen.queryByLabelText("Web address")).toBeNull();
  click("Save");
  await waitFor(() => {
    expect(document.activeElement).toBe(screen.getByLabelText("Web address"));
  });
  expect(screen.getByText(/“Web address” needs a look/)).toBeTruthy();
});

test("Save goes to a wrong field that this kind does not use, which can be taken out", async () => {
  const { now } = await open("new", []);
  const choose = (kind: Kind) => {
    fireEvent.change(screen.getByLabelText("Kind of source"), { target: { value: kind } });
  };
  type(title, "Mud");
  click("More");
  type("ISBN", "1".repeat(2001));
  choose("letter");
  click("Save");
  expect(document.activeElement).toBe(button("Take out ISBN"));
  expect(screen.getByText(/“ISBN” needs a look/)).toBeTruthy();
  click("Take out ISBN");
  click("Save");
  await isSaved();
  expect(now.sources).toHaveLength(1);
});

test("a kind with its title under More: Save still goes somewhere", async () => {
  await open("new");
  fireEvent.change(screen.getByLabelText("Kind of source"), { target: { value: "letter" } });
  click("Save");
  expect(document.activeElement?.closest('[data-field="author"]')).not.toBeNull();
});

test("Save with nothing to save says that", async () => {
  await open(rivers.id);
  click("Save");
  expect(screen.getByText("There is nothing new to save.")).toBeTruthy();
});

test("an earlier version is put back also after someone else has saved", async () => {
  const all = await open(rivers.id);
  type(title, "Mud");
  click("Save");
  await isSaved();
  click("Earlier versions");
  await screen.findByText("A History of Rivers", { selector: "dd" });
  const [now] = all.now.sources.filter(({ id }) => id === rivers.id);
  if (now === undefined) throw new Error("none");
  all.save(rivers.id, { ...now, fields: { ...now.fields, title: "Theirs" } });
  fireEvent.click(screen.getAllByRole("button", { name: /^Put back/ }).at(-1) as HTMLElement);
  await showed("Press Put back again");
  expect(value(title)).toBe("Theirs");
  await waitFor(() => {
    expect(screen.getAllByRole("button", { name: /^Put back/ })).toHaveLength(2);
  });
  fireEvent.click(screen.getAllByRole("button", { name: /^Put back/ }).at(-1) as HTMLElement);
  await waitFor(() => {
    expect(value(title)).toBe("A History of Rivers");
  });
});

test.each(["/outline", "/settings", "/sources"])("signing out at %s asks first", async (path) => {
  const { server } = await open(rivers.id);
  type(title, "Mud");
  cleanup();
  history.replaceState(null, "", path);
  render(<App origin={site.public_origin} site={site} />);
  fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText(/This browser keeps it/)).toBeTruthy();
  expect(server.count("POST /auth/sign-out")).toBe(0);
  fireEvent.click(dialog.getByRole("button", { name: "Sign out" }));
  await screen.findByRole("heading", { name: "Sign in" });
});

test("a date saved as plain words that can be read is printed as read, and saving mends it", async () => {
  const old = { ...news, id: 900, fields: { ...news.fields, issued: { literal: "6/7/1987" } } };
  const { now } = await open(900, [old]);
  await screen.findByText("Read as June 7, 1987");
  await waitFor(() => {
    expect(printed()).toContain("June 7, 1987");
  });
  click("Save");
  await waitFor(() => {
    expect(now.sources[0]?.fields.issued).toEqual({ "date-parts": [[1987, 6, 7]] });
  });
});

test("a contributor whose source was removed is told whom to ask, and finds the words again", async () => {
  const all = await open(rivers.id, some, { ...me, role: "contributor" });
  type(title, "Mud");
  const removed = all.routes[`POST /sources/${rivers.id}/remove`] as (body: unknown) => object;
  removed(null);
  click("Save");
  await waitFor(() => {
    expect(screen.getAllByText(/Ask the person who runs the book to put it back/)).not.toHaveLength(
      0,
    );
  });
  expect(screen.queryByText(/Put the source back first/)).toBeNull();
  expect(value(title)).toBe("Mud");
  fireEvent.click(screen.getByRole("link", { name: "All sources" }));
  fireEvent.click(await screen.findByRole("link", { name: /^Mud/ }));
  await waitFor(() => {
    expect(value(title)).toBe("Mud");
  });
});

test("the focus goes to the form after Bring mine back, and to the preview after Try again", async () => {
  formatter.fails = true;
  await open(rivers.id);
  type(title, "Mud");
  click("Discard changes");
  click("Bring mine back");
  expect(document.activeElement).toBe(screen.getByLabelText("Kind of source"));
  const again = button("Try again");
  again.focus();
  formatter.fails = false;
  fireEvent.click(again);
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "How it is printed" }));
});

test("how a date was read is said aloud once it is typed", async () => {
  await open(news.id);
  const said = () =>
    [...document.querySelectorAll('.source-form [aria-live="polite"]')].map(
      (one) => one.textContent,
    );
  expect(said().join("")).toBe("");
  type("Date of the issue", "6/7/1987");
  await waitFor(
    () => {
      expect(said()).toContain("Read as June 7, 1987");
    },
    { timeout: 3000 },
  );
});

test("reading the list again leaves the fields of the form, and the focus, as they are", async () => {
  history.replaceState(null, "", "/sources");
  const { routes } = sourcesModel();
  const server = fakeServer({ "GET /me": me, ...routes });
  render(<App origin={site.public_origin} site={site} />);
  const link = await screen.findByRole("link", { name: "A History of Rivers" });
  let answer: () => void = () => undefined;
  server.routes["GET /sources"] = () =>
    new Promise((resolve) => {
      answer = () => {
        resolve((routes["GET /sources"] as () => object)());
      };
    });
  fireEvent.click(link);
  const [last] = await screen.findAllByLabelText("Last name");
  last?.focus();
  answer();
  await settle();
  await settle();
  expect(document.activeElement).toBe(last);
});

test("what is typed in another window stays apart, and is not taken by a save here", async () => {
  const first = await open(rivers.id);
  type(title, "Typed in A");
  await settle();
  const key = new URLSearchParams(location.search).get("draft") ?? "";
  first.unmount();
  // The other window is still there.
  const release = await browser.locks().hold(`source-${key}`);
  const { now } = await open(rivers.id);
  expect(value(title)).toBe("A History of Rivers");
  type("Publisher", "Typed in B");
  click("Save");
  await isSaved();
  expect(isKeptHere("Typed in A")).toBe(true);
  type("Publisher", "More in B");
  click("Discard changes");
  expect(isKeptHere("Typed in A")).toBe(true);
  expect(now.sources.find(({ id }) => id === rivers.id)?.fields.publisher).toBe("Typed in B");
  release();
});

test("the fields that a kind prints, and the form does not ask for, are shown when filled in", async () => {
  const one = { ...news, id: 901, fields: { ...news.fields, medium: "microfilm", ISBN: "12" } };
  await open(901, [one]);
  expect(value("Form")).toBe("microfilm");
  const kept = screen.getByRole("region", { name: "Also kept" });
  expect(kept.textContent).toContain("ISBN12");
  expect(kept.textContent).toContain("not printed");
  expect(kept.textContent).not.toContain("microfilm");
});

test("a source with a new number from a restored backup, but no change, says so", async () => {
  await open(rivers.id, [{ ...rivers, revision: 63_000_000 }]);
  click("Earlier versions");
  await screen.findByText("It has not been changed yet.");
});

/** As after a backup was put back that was made before the source was. */
const forget = (now: { sources: Source[] }, id: number) => {
  now.sources = now.sources.filter((one) => one.id !== id);
};
const isAddedAgain = async (now: { sources: Source[] }, words: string) => {
  await waitFor(() => {
    expect(location.pathname).toBe(`/sources/${now.sources.at(-1)?.id}`);
  });
  await isSaved();
  expect(now.sources.filter(({ fields }) => fields.title === words)).toHaveLength(1);
  expect(draftsOf("a")).toEqual([]);
};

test("a source that is gone when it is saved is offered as a new one, with all that was typed", async () => {
  const { now, server } = await open(rivers.id);
  type(title, "Mud");
  forget(now, rivers.id);
  click("Save");
  await showed("Saving adds it again");
  await waitFor(() => {
    expect(value(title)).toBe("Mud");
  });
  expect(server.count("POST /sources")).toBe(0);
  click("Save");
  await isAddedAgain(now, "Mud");
  expect(now.sources.at(-1)?.fields.publisher).toBe(rivers.fields.publisher);
  expect(server.count("POST /sources")).toBe(1);
});

test("unsaved words for a source that is gone are opened from the list, discarded, brought back, and saved once", async () => {
  const { now, server, routes, reload } = await open(rivers.id);
  type(title, "Mud");
  forget(now, rivers.id);
  click(/^Sign out/);
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Stay here" }));
  fireEvent.click(screen.getByRole("link", { name: "All sources" }));
  await screen.findByText(/Changes to a source that is no longer there/);
  fireEvent.click(screen.getByRole("link", { name: "Mud" }));
  await showed("Saving adds it again");
  await waitFor(() => {
    expect(value(title)).toBe("Mud");
  });
  await reload();
  expect(value(title)).toBe("Mud");
  click("Discard changes");
  expect(draftsOf("a")).toEqual([]);
  click("Bring mine back");
  expect(value(title)).toBe("Mud");
  type(title, "Clay");
  // It is added, but nobody hears of it.
  const real = routes["POST /sources"] as (body: unknown) => object;
  server.routes["POST /sources"] = (body) => {
    real(body);
    throw new Error("the connection is gone");
  };
  click("Save");
  await showed("cannot be reached");
  server.routes["POST /sources"] = real;
  click("Save");
  await isAddedAgain(now, "Clay");
});

test("a source that is gone and has no unsaved words is not found", async () => {
  history.replaceState(null, "", "/sources/987");
  fakeServer({ "GET /me": me, ...sourcesModel(some).routes });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 1, name: /not here|not found|no page/i });
});

test("what is typed while a new source is being saved is kept, and is on its page", async () => {
  const { server, now, routes } = await open("new", []);
  const real = routes["POST /sources"] as (body: unknown) => object;
  let answer: () => void = () => undefined;
  server.routes["POST /sources"] = (body) =>
    new Promise((resolve) => {
      answer = () => {
        const made = real(body);
        Object.assign(server.routes, routes);
        resolve(made);
      };
    });
  type(title, "Mud");
  click("Save");
  await waitFor(() => {
    expect(server.count("POST /sources")).toBe(1);
  });
  type(title, "Mud and Clay");
  answer();
  await waitFor(() => {
    expect(location.pathname).toBe(`/sources/${now.sources[0]?.id}`);
  });
  await waitFor(() => {
    expect(value(title)).toBe("Mud and Clay");
  });
  expect(now.sources[0]?.fields.title).toBe("Mud");
  expect(screen.getByText("Not saved yet")).toBeTruthy();
  expect(draftsOf("a")).toHaveLength(1);
  click("Save");
  await isSaved();
  expect(now.sources.map(({ fields }) => fields.title)).toEqual(["Mud and Clay"]);
  expect(draftsOf("a")).toEqual([]);
});

test("a source that is added again may get the number it had", async () => {
  const { now, server } = await open(rivers.id);
  type(title, "Mud");
  forget(now, rivers.id);
  click("Save");
  await showed("Saving adds it again");
  const quick = server.routes["GET /sources"] as (body: unknown) => object;
  server.routes["GET /sources"] = (body) =>
    new Promise((resolve) => {
      setTimeout(() => {
        resolve(quick(body));
      }, 20);
    });
  const field = await screen.findByLabelText(title);
  const reads = server.count("GET /sources");
  await act(() => new Promise((resolve) => setTimeout(resolve, 500)));
  expect(field.isConnected).toBe(true); // the list is read again, and the form stays
  expect(server.count("GET /sources")).toBeLessThanOrEqual(reads + 1);
  server.routes["POST /sources"] = (body) => {
    const { kind, fields, note, always_listed } = body as Source;
    const made = { ...rivers, kind, fields, note, always_listed, revision: 1 };
    now.sources.push(made);
    return made;
  };
  click("Save");
  await isAddedAgain(now, "Mud");
  expect(value(title)).toBe("Mud");
  expect(screen.queryByText("This source is no longer there")).toBeNull();
});
