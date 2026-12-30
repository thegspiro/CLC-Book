import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  history.replaceState(null, "", path);
  const model = sourcesModel(start);
  const server = fakeServer({ "GET /me": me, ...subjectsModel().routes, ...model.routes });
  const site = { public_origin: "https://book.example.org" };
  render(
    <StrictMode>
      <App origin={site.public_origin} site={site} />
    </StrictMode>,
  );
  return { ...model, server };
}

const title = "Title of the book";
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const type = async (label: string, value: string) => {
  fireEvent.change(await screen.findByLabelText(label), { target: { value } });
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
  click("Save");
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
