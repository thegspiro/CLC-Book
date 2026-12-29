import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../App";
import { draftFor, forgetHere } from "../sources/drafts";
import { kinds } from "../sources/kinds";
import { cafe, gone, news, rivers, some, sourcesModel, talk } from "../sources/sample";
import type { Kind, Source } from "../sources/types";
import { fakeServer, me } from "../testing";

const site = { public_origin: "https://book.example.org" };

const formatter = vi.hoisted(() => ({ fails: false }));
vi.mock("../sources/formatter", async (original) => {
  const real = await original<typeof import("../sources/formatter")>();
  return {
    ...real,
    loadFormatting: (edition: "18" | "17") =>
      formatter.fails ? Promise.reject(new Error("offline")) : real.loadFormatting(edition),
    useFormatting: (edition: "18" | "17") => {
      const found = real.useFormatting(edition);
      return formatter.fails ? { ...found, formatting: "failed" } : found;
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
    ...{ ...model, server },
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
  expect(draftFor("a", "new")).toBeNull();
});

test("names move up and are removed, and the focus stays with them", async () => {
  await open(rivers.id);
  click("Move up Bo Roe");
  const first = () => {
    const [row] = document.querySelectorAll<HTMLElement>('[data-field="author"] .name');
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
  const italic = document.querySelector(".print i");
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
    ...{ "container-title": "Stream News", issued: { literal: "May 1978" } },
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
  expect(draftFor("a", rivers.id)).toBeNull();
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
  expect(draftFor("a", rivers.id)).toBeNull();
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
