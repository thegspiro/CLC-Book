import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../App";
import { draftsOf, forgetHere } from "../sources/drafts";
import { news, rivers, some, sourcesModel } from "../sources/sample";
import type { Source } from "../sources/types";
import { draftsOf as subjectDraftsOf } from "../subjects/drafts";
import { subjectsModel, thomas } from "../subjects/sample";
import { fakeServer, me } from "../testing";
import { browser } from "../writing/browser";
import type { Locks } from "../writing/locks";

/** What is held, by the name of the lock. */
const held = new Set<string>();
/** Unsaved words that were kept while another window could have taken them. */
const free: string[] = [];
/** Whether a lock that is asked for is given. If not, it is once this is true again. */
let grants = true;

const later = () => new Promise((resolve) => setTimeout(resolve, 5));
/** Locks that take their time, as those of a browser do. */
const lateLocks = (): Locks => ({
  async hold(id) {
    do await later();
    while (!grants || held.has(id));
    held.add(id);
    return () => held.delete(id);
  },
  async claim(id) {
    await later();
    if (held.has(id)) return null;
    held.add(id);
    return () => held.delete(id);
  },
});

const { locks } = browser;
beforeEach(() => {
  held.clear();
  free.length = 0;
  grants = true;
  forgetHere();
  browser.locks = lateLocks;
  const real = Object.getOwnPropertyDescriptor(Storage.prototype, "setItem")?.value as (
    this: Storage,
    name: string,
    value: string,
  ) => void;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
    const [, kind, key] = /^clc\.(source|subject)-draft\.(\w+)\./.exec(name) ?? [];
    if (kind !== undefined && !held.has(`${kind}-${key}`)) free.push(value);
    real.call(this, name, value);
  });
});
afterEach(() => {
  browser.locks = locks;
  vi.restoreAllMocks();
});

function open(path: string, start: Source[] = some) {
  const model = sourcesModel(start);
  const server = fakeServer({ "GET /me": me, ...subjectsModel().routes, ...model.routes });
  const site = { public_origin: "https://book.example.org" };
  /** Another window, or the first one. All windows of a browser have the same storage. */
  const show = () => {
    history.replaceState(null, "", path);
    const { container } = render(
      <StrictMode>
        <App origin={site.public_origin} site={site} />
      </StrictMode>,
    );
    return within(container);
  };
  const one = show();
  /** Holds the answer to this back, once it has come to the server. */
  const slow = (route: string) => {
    const real = model.routes[route] as (body: unknown) => object;
    let answer: (isLost?: boolean) => void = () => undefined;
    server.routes[route] = (body) =>
      new Promise((resolve, reject) => {
        server.routes[route] = real;
        answer = (isLost = false) => {
          if (isLost) reject(new Error("the connection is gone"));
          else resolve(real(body));
          Object.assign(server.routes, model.routes); // one that was made has its own
        };
      });
    return async (isLost?: boolean) => {
      answer(isLost);
      await settle();
    };
  };
  return { ...model, server, one, show, slow };
}

const title = "Title of the book";
const click = (name: string) =>
  fireEvent.click(screen.getByText(name, { selector: "button, button *" }));
/** Without find…(), which prints the whole page each time that it does not find it yet. */
const found = async (look: () => HTMLElement | null) => {
  await waitFor(() => {
    expect(look() !== null).toBe(true);
  });
  return look() as HTMLElement;
};
const type = async (label: string, value: string) => {
  fireEvent.change(await found(() => screen.queryByLabelText(label)), { target: { value } });
};
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 30)));

test.each([
  [`/sources/${rivers.id}`, title, draftsOf],
  ["/sources/new", title, draftsOf],
  [`/people/${thomas.id}`, "Name", subjectDraftsOf],
])("at %s the first letter is this window's from the start", async (path, label, kept) => {
  open(path);
  await type(label, "M");
  expect(kept("a")).toHaveLength(1);
  expect(free).toEqual([]);
});

test("a form takes no words before it has a key of its own", async () => {
  grants = false;
  open(`/sources/${rivers.id}`);
  await screen.findByRole("heading", { level: 1 });
  await settle();
  expect(screen.queryByLabelText(title)).toBeNull();
  grants = true;
  await type(title, "M");
  expect(free).toEqual([]);
});

test("after a discard the next words are this window's too", async () => {
  open(`/sources/${rivers.id}`);
  await type(title, "Mud");
  await settle();
  free.length = 0;
  click("Discard changes");
  await type(title, "Clay");
  expect(draftsOf("a").map(({ form }) => form.text.title)).toEqual(["Clay"]);
  expect(free).toEqual([]);
});

test("a key that was sent is not used for something else, and the next one is held by then", async () => {
  const { server } = open("/sources/new", []);
  await type(title, "Mud");
  await settle();
  free.length = 0;
  server.routes["POST /sources"] = () => {
    throw new Error("the connection is gone");
  };
  grants = false;
  click("Save");
  await settle();
  expect(server.count("POST /sources")).toBe(0); // it waits for the lock on the next one
  grants = true;
  await screen.findByRole("alert");
  const { key } = server.bodies["POST /sources"] as { key: string };
  expect(draftsOf("a").map((one) => one.key)).toEqual([key]);
  click("Discard changes");
  await type(title, "Clay");
  const [clay] = draftsOf("a");
  expect(clay?.form.text.title).toBe("Clay");
  expect(clay?.key).not.toBe(key);
  expect(free).toEqual([]);
});

test("what is typed while something new is saved is this window's all the way to its page", async () => {
  const { server, routes, now } = open("/sources/new", []);
  await type(title, "Mud");
  await settle();
  free.length = 0;
  const real = routes["POST /sources"] as (body: unknown) => object;
  let answer: () => void = () => undefined;
  server.routes["POST /sources"] = (body) =>
    new Promise((resolve) => {
      answer = () => {
        resolve(real(body));
      };
    });
  click("Save");
  await waitFor(() => {
    expect(server.count("POST /sources")).toBe(1);
  });
  await type(title, "Mud and Clay");
  answer();
  await waitFor(() => {
    expect(location.pathname).toBe(`/sources/${now.sources[0]?.id}`);
  });
  await waitFor(() => {
    expect(screen.getByLabelText<HTMLInputElement>(title).value).toBe("Mud and Clay");
  });
  expect(draftsOf("a")).toHaveLength(1);
  expect(free).toEqual([]);
});

test("what is typed after one was saved in a better form only is this window's too", async () => {
  const old = { ...news, id: 900, fields: { ...news.fields, issued: { literal: "6/7/1987" } } };
  const { now } = open("/sources/900", [old]);
  await screen.findByText("Read as June 7, 1987");
  click("Save");
  await settle();
  expect(now.sources[0]?.revision).toBe(2);
  await type("Name of the magazine or newsletter", "Mud");
  expect(draftsOf("a")).toHaveLength(1);
  expect(free).toEqual([]);
});

test("two windows on one record: what one discards takes nothing from the other", async () => {
  const { one, show } = open(`/sources/${rivers.id}`);
  const typeIn = async (at: typeof one, label: string, value: string) => {
    fireEvent.change(await at.findByLabelText(label), { target: { value } });
  };
  await one.findByLabelText(title);
  // No lock that is asked for from here on is given before the other window has looked.
  grants = false;
  await typeIn(one, title, "Mine");
  const other = show();
  await settle();
  await settle();
  grants = true;
  await typeIn(other, "Publisher", "Other Press");
  expect(other.getByLabelText<HTMLInputElement>(title).value).toBe("A History of Rivers");
  expect(draftsOf("a")).toHaveLength(2);
  fireEvent.click(other.getByRole("button", { name: "Discard changes" }));
  expect(draftsOf("a").map(({ form }) => form.text.title)).toEqual(["Mine"]);
});

/** What is stored, by its title, and for which source. */
const stored = () => draftsOf("a").map(({ form, source }) => [form.text.title, source]);
const goTo = async (name: string) => {
  fireEvent.click(await found(() => screen.queryByText(name, { selector: "a, a *" })));
};
const isShown = (words: string) =>
  waitFor(() => {
    expect(screen.queryByLabelText<HTMLInputElement>(title)?.value).toBe(words);
  });

test("a save that ends after its form was left takes nothing from the one that went on", async () => {
  const { slow, now } = open(`/sources/${rivers.id}`);
  const answer = slow(`PUT /sources/${rivers.id}`);
  await type(title, "Mud");
  click("Save");
  await goTo("All sources");
  await goTo("A History of Rivers");
  await isShown("Mud");
  await type(title, "Mud and Clay");
  const address = location.href;
  await answer();
  expect(now.sources.find(({ id }) => id === rivers.id)?.fields.title).toBe("Mud");
  expect(stored()).toEqual([["Mud and Clay", rivers.id]]);
  expect(location.href).toBe(address);
  await isShown("Mud and Clay");
});

test("it does not bring back what was discarded meanwhile either", async () => {
  const { slow } = open(`/sources/${rivers.id}`);
  const answer = slow(`PUT /sources/${rivers.id}`);
  await type(title, "Mud");
  click("Save");
  await type(title, "Clay");
  await goTo("All sources");
  await goTo("A History of Rivers");
  await isShown("Clay");
  click("Discard changes");
  await answer();
  expect(stored()).toEqual([]);
});

test.each([
  [false, []],
  [true, [["Mud", rivers.id]]],
])("words that nobody went on with stay only if the answer is lost: %s", async (isLost, left) => {
  const { slow } = open(`/sources/${rivers.id}`);
  const answer = slow(`PUT /sources/${rivers.id}`);
  await type(title, "Mud");
  click("Save");
  await goTo("All sources");
  await answer(isLost);
  expect(stored()).toEqual(left);
  expect(location.pathname).toBe("/sources");
});

test("something new that is made after its form was left: the form that went on keeps its words", async () => {
  const { slow, now } = open("/sources/new", []);
  const answer = slow("POST /sources");
  await type(title, "Mud");
  click("Save");
  await settle();
  await type(title, "Mud, too");
  await goTo("All sources");
  await goTo("Mud, too");
  await isShown("Mud, too");
  await type(title, "Mud and Clay");
  await answer();
  expect(stored()).toEqual([["Mud and Clay", null]]);
  expect(location.pathname).toBe("/sources/new"); // it takes nobody away from there
  click("Save");
  await waitFor(() => {
    expect(stored()).toEqual([]);
  });
  expect(now.sources.map(({ fields }) => fields.title)).toEqual(["Mud and Clay"]);
});

test("what was typed for it after Save, and nobody went on with, is then for the one that was made", async () => {
  const { slow, now } = open("/sources/new", []);
  const answer = slow("POST /sources");
  await type(title, "Mud");
  click("Save");
  await settle();
  await type(title, "Mud and Clay");
  await goTo("All sources");
  await answer();
  expect(stored()).toEqual([["Mud and Clay", now.sources[0]?.id]]);
  expect(location.pathname).toBe("/sources");
});

test("the words that were looked for are this window's when they become a new source", async () => {
  open(`/people/${thomas.id}`);
  fireEvent.click(await screen.findByRole("button", { name: "Born" }));
  fireEvent.click(screen.getByRole("button", { name: "Name its source for Born" }));
  const dialog = within(await screen.findByRole("dialog"));
  await type("Find a source", "Lamp oil");
  fireEvent.click(await dialog.findByRole("button", { name: "Add “Lamp oil” as a new source" }));
  await isShown("Lamp oil");
  expect(stored()).toEqual([["Lamp oil", null]]);
  expect(free).toEqual([]);
  click("Back to your sources"); // nothing was typed for it, so nothing stays
  await dialog.findByLabelText("Find a source");
  expect(stored()).toEqual([]);
});

test("what was changed back while it was saved is kept, also if the form was left by then", async () => {
  const { slow, now } = open(`/sources/${rivers.id}`);
  const answer = slow(`PUT /sources/${rivers.id}`);
  await type(title, "Mud");
  click("Save");
  await type(title, "A History of Rivers");
  expect(stored()).toEqual([]); // so far it is what is saved
  await goTo("All sources");
  await answer();
  expect(now.sources.find(({ id }) => id === rivers.id)?.fields.title).toBe("Mud");
  expect(stored()).toEqual([["A History of Rivers", rivers.id]]);
  await goTo("Mud");
  await isShown("A History of Rivers");
});

test("something new that was emptied while it was saved is kept so, also if the form was left", async () => {
  const { slow, now } = open("/sources/new", []);
  const answer = slow("POST /sources");
  await type(title, "Mud");
  click("Save");
  await settle();
  await type(title, "");
  expect(stored()).toEqual([]);
  await goTo("All sources");
  await answer();
  expect(now.sources.map(({ fields }) => fields.title)).toEqual(["Mud"]);
  expect(stored()).toEqual([["", now.sources[0]?.id]]);
});
