import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "../api";
import { App } from "../App";
import { cafe, some, sourcesModel } from "../sources/sample";
import { fakeServer, me } from "../testing";
import { Queue } from "../uploads/queue";
import { file as sample, offline, serve, signedOut } from "../uploads/sample";
import { keep, keptFor } from "./kept";
import type { Part, SourceFile } from "./types";

const queues = vi.hoisted((): { now: unknown } => ({ now: null }));
vi.mock("../uploads/queue", async (original) => ({
  ...(await original<object>()),
  uploadsFor: () => queues.now,
}));
/** Where the files go. `failure` is what each request there meets, if anything. */
let store: ReturnType<typeof serve>;
let failure: ((call: string) => Error | null) | null = null;
beforeEach(() => {
  failure = null;
  store = serve((call) => failure?.(call) ?? null);
  queues.now = new Queue(store.server);
});
afterEach(() => {
  vi.useRealTimers();
});

const site = { public_origin: "https://book.example.org" };

export const text: SourceFile = {
  ...{ id: 5, source_id: cafe.id, kind: "text", recording_id: null, file_name: "News.pdf" },
  ...{ extension: "pdf", bytes: 1_200_000, first_page: 1, has_pages: true, is_ready: true },
  ...{
    error: null,
    parts: 3,
    waiting: 0,
    failed: 0,
    created_at: "2026-03-01T09:00:00Z",
    removed: false,
  },
};
const recording: SourceFile = {
  ...{ ...text, id: 6, kind: "recording", file_name: "Talk.mp3", extension: "mp3" },
  ...{ has_pages: false, parts: 0 },
};
const transcript: SourceFile = {
  ...{ ...text, id: 7, kind: "transcript", file_name: "Talk.srt", extension: "srt" },
  ...{ recording_id: 6, has_pages: false, parts: 2 },
};
const part = (n: number, words: string, more: Partial<Part> = {}): Part => ({
  ...{ n, words, was: null, starts_ms: null, ends_ms: null, scan: null, ...more },
});

async function open(
  path: string,
  files: SourceFile[],
  more: Record<string, object> = {},
  who: object = me,
) {
  history.replaceState(null, "", path);
  const model = sourcesModel(some);
  const now = { files };
  const server = fakeServer({
    ...{ "GET /me": who, ...model.routes, "GET /source-files": () => ({ files: now.files }) },
    [`GET /source-passages?source_id=${cafe.id}`]: { passages: [] },
    ...more,
  });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("heading", { level: 1 });
  return { server, now };
}
const page = `/sources/${cafe.id}`;
const section = () => screen.findByRole("region", { name: "Texts and recordings" });
const button = (name: string | RegExp) => screen.getByRole("button", { name });

/** Chooses a file, as in the window that the button opens. */
async function choose(at: number, file: File) {
  await screen.findByRole("button", { name: "Add a text" });
  const inputs = (await section()).querySelectorAll("input[type=file]");
  fireEvent.change(inputs[at] as Element, { target: { files: [file] } });
}

test("a recording and its transcript are one, and what was removed is apart", async () => {
  await open(page, [text, recording, transcript, { ...text, id: 8, removed: true }]);
  const its = within(await section());
  expect((await its.findAllByRole("link")).map((one) => one.getAttribute("href"))).toEqual([
    `/sources/${cafe.id}/files/5`,
    `/sources/${cafe.id}/files/6`,
  ]);
  expect(its.getByText("Text, 3 pages, 1.2 MB")).toBeTruthy();
  expect(its.getByText("Recording with its transcript, 1.2 MB")).toBeTruthy();
  expect(its.getByRole("button", { name: "1 removed file" })).toBeTruthy();
});

test("a reviewer is not told of them, and nothing is asked for", async () => {
  const { server } = await open(page, [text], {}, { ...me, role: "reviewer" });
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(screen.queryByText("Texts and recordings")).toBeNull();
  expect(server.count("GET /source-files")).toBe(0);
});

test("a file that is sent is attached, also when the first try has no answer", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { server, now } = await open(page, []);
  server.routes["POST /source-files"] = { error: "unavailable", status: 503 };
  await choose(0, new File(["words"], "News.pdf"));
  await screen.findByText(/^Waiting for the server. It goes on by itself/);
  // It may be part of the source already, so it is not called back any more.
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  const first = server.bodies["POST /source-files"] as { key: string };
  expect(first).toMatchObject({ source_id: cafe.id, kind: "text", upload_id: 1 });
  expect(leaves()).toBe(false);
  now.files = [text];
  server.routes["POST /source-files"] = text;
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  await screen.findByRole("link", { name: "News.pdf" });
  // The file is there already, so only the last step was done again, with the same key.
  expect(store.calls).toEqual(["begin News.pdf", "put 1 0"]);
  expect(server.bodies["POST /source-files"]).toEqual(first);
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(leaves()).toBe(true);
});

/** Whether the window closes without a question. */
const leaves = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

test("another try goes on from where the file stopped", async () => {
  const { server } = await open(page, []);
  failure = (call) => (call === "put 1 4000000" ? new ApiError(507, "no_room") : null);
  await choose(1, sample("Talk.mp3", 5_000_000));
  await screen.findByText(/It is not here yet. There is no room left/);
  expect(leaves()).toBe(false);
  failure = null;
  server.routes["POST /source-files"] = recording;
  fireEvent.click(button("Try again"));
  await waitFor(() => {
    expect(server.count("POST /source-files")).toBe(1);
  });
  expect(store.calls).toEqual([...["begin Talk.mp3", "put 1 0", "put 1 4000000", "put 1 4000000"]]);
});

test("a file that the server gave up meanwhile is sent again", async () => {
  const { server } = await open(page, []);
  server.routes["POST /source-files"] = { error: "not_found", status: 404 };
  await choose(0, new File(["words"], "News.pdf"));
  await screen.findByText(/The server does not have this file any more/);
  server.routes["POST /source-files"] = text;
  fireEvent.click(button("Try again"));
  await waitFor(() => {
    expect(server.bodies["POST /source-files"]).toMatchObject({ upload_id: 2 });
  });
});

test("signing out asks first while files are on their way", async () => {
  const { server } = await open(page, [], { "POST /auth/sign-out": {} });
  failure = (call) => (call.startsWith("put") ? offline : null);
  await choose(1, new File(["x"], "Talk.mp3"));
  await screen.findByText(/^Waiting for the connection/);
  fireEvent.click(button("Sign out"));
  const asks = within(await screen.findByRole("dialog", { name: "Files are still being sent" }));
  fireEvent.click(asks.getByRole("button", { name: "Stay here" }));
  expect(server.count("POST /auth/sign-out")).toBe(0);
  fireEvent.click(button("Sign out"));
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", { name: "Sign out" }),
  );
  await waitFor(() => {
    expect(server.count("POST /auth/sign-out")).toBe(1);
  });
  await waitFor(() => {
    expect(store.calls.at(-1)).toBe("give up 1");
  });
});

test("one that is too large, or empty, is not sent at all", async () => {
  await open(page, []);
  const large = new File(["x"], "Large.srt");
  Object.defineProperty(large, "size", { value: 6_000_000 });
  await choose(2, large);
  await screen.findByText(/This file is too big for a transcript/);
  await choose(0, new File([], "Empty.txt"));
  await screen.findByText(/There is nothing in this file/);
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(store.calls).toEqual([]);
  expect(leaves()).toBe(true);
});

test("sending can be stopped", async () => {
  await open(page, []);
  failure = (call) => (call.startsWith("put") ? offline : null);
  await choose(1, new File(["x"], "Talk.mp3"));
  await screen.findByRole("progressbar", { name: "Talk.mp3" });
  await screen.findByText(/^Waiting for the connection/);
  fireEvent.click(button("Stop"));
  expect(store.calls.at(-1)).toBe("give up 1");
  expect(screen.queryByText("Talk.mp3")).toBeNull();
});

test("one that could not be read says why, and is read again when asked", async () => {
  const broken = { ...text, is_ready: false, parts: 0, error: "locked_pdf" };
  const { server } = await open(page, [broken], {
    "POST /source-files/5/read-again": { ...broken, error: null },
  });
  await screen.findByText(/It could not be read. This PDF opens only with a password/);
  fireEvent.click(button("Read it again"));
  await screen.findByText(/It is being read/);
  expect(server.count("POST /source-files/5/read-again")).toBe(1);
});

test("a page is read, turned, and cited by its printed number", async () => {
  await open(`${page}/files/5`, [{ ...text, first_page: 44 }], {
    "GET /source-files/5/parts?first=0&count=1": { parts: [part(0, "The hall")] },
    "GET /source-files/5/parts?first=1&count=1": { parts: [part(1, "on Maple Street")] },
  });
  await screen.findByText("The hall");
  fireEvent.click(button("Next page"));
  await screen.findByText("on Maple Street");
  expect(location.search).toBe("?part=1");
  fireEvent.click(button("Cite page 45"));
  await screen.findByText(/^Ready to cite: page 45/);
  expect(JSON.parse(localStorage.getItem("clc.attached.cite.a") ?? "")).toMatchObject({
    ...{ source_id: cafe.id, locator: { type: "page", value: "45" } },
  });
  const field = screen.getByRole("textbox", { name: "Page" });
  fireEvent.change(field, { target: { value: "99" } });
  fireEvent.submit(field);
  await screen.findByText("There is no page 99.");
});

test("a correction that somebody else was ahead of is not lost", async () => {
  const { server } = await open(`${page}/files/5`, [text], {
    "GET /source-files/5/parts?first=0&count=1": { parts: [part(0, "Tbe hall")] },
    "PUT /source-files/5/parts/0": { error: "words_changed", status: 409 },
  });
  await screen.findByText("Tbe hall");
  fireEvent.click(button("Correct the words"));
  server.routes["GET /source-files/5/parts?first=0&count=1"] = { parts: [part(0, "The Hall")] };
  const field = () => screen.getByRole("textbox", { name: "Words of Page 1" });
  fireEvent.change(field(), { target: { value: "The hall" } });
  expect(keptFor("a", 5, 0)).toMatchObject({ before: "Tbe hall", words: "The hall" });
  fireEvent.click(button("Save"));
  await screen.findByText("The Hall");
  expect(field()).toHaveProperty("value", "The hall");
  server.routes["PUT /source-files/5/parts/0"] = part(0, "The hall", { was: "Tbe hall" });
  fireEvent.click(button("Save"));
  await waitFor(() => {
    expect(screen.queryByRole("textbox", { name: "Words of Page 1" })).toBeNull();
  });
  expect(server.bodies["PUT /source-files/5/parts/0"]).toEqual({
    ...{ before: "The Hall", words: "The hall" },
  });
  expect(keptFor("a", 5, 0)).toBeNull();
});

test("what was typed and not saved is there again", async () => {
  keep("a", 5, 0, { before: "Tbe hall", words: "The ha" });
  await open(`${page}/files/5`, [text], {
    "GET /source-files/5/parts?first=0&count=1": { parts: [part(0, "Tbe hall")] },
  });
  expect(await screen.findByRole("textbox", { name: "Words of Page 1" })).toHaveProperty(
    "value",
    "The ha",
  );
});

test("a transcript leads to its recording, and a line is corrected where it stands", async () => {
  const lines = [
    part(0, "We met here", { starts_ms: 1000, ends_ms: 2000 }),
    part(1, "in the haul", { starts_ms: 65_000, ends_ms: 66_000 }),
  ];
  const { server } = await open(`${page}/files/7`, [recording, transcript], {
    "GET /source-files/7/parts?first=0": { parts: lines },
    "PUT /source-files/7/parts/1": { ...lines[1], words: "in the hall", was: "in the haul" },
  });
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Talk.mp3");
  await screen.findByText("in the haul");
  expect(document.querySelector("audio")?.getAttribute("src")).toBe("/api/source-files/6/file");
  expect(button("Play from 1:05")).toBeTruthy();
  fireEvent.click(button("Correct the words"));
  fireEvent.click(button("in the haul"));
  const field = screen.getByRole("textbox", { name: "Words at 1:05" });
  fireEvent.change(field, { target: { value: "in the hall" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await screen.findByText("in the hall");
  expect(server.bodies["PUT /source-files/7/parts/1"]).toEqual({
    ...{ before: "in the haul", words: "in the hall" },
  });
});

test("words are found in all of them, and cited from there", async () => {
  const match = {
    ...{ n: 1, last: 2, start: 3, end: 9, starts_ms: null, ends_ms: null },
    ...{ before: "on ", words: "Maple", after: " Street" },
  };
  const { server } = await open("/sources/find?words=maple", [text], {
    "POST /source-files/find": { total: 12, files: [{ file_id: 5, count: 12, matches: [match] }] },
  });
  await screen.findByText("12 places in 1 file. Not all of them are shown here.");
  expect(server.bodies["POST /source-files/find"]).toEqual({ words: "maple" });
  expect(screen.getByRole("link", { name: /on Maple Street/ }).getAttribute("href")).toBe(
    `/sources/${cafe.id}/files/5?part=1&find=maple`,
  );
  fireEvent.click(button("Cite pages 2–3"));
  await screen.findByText(/^Ready to cite: pages 2–3/);
});

/** An answer that comes when the test says so. */
function later() {
  let answer: (value: object) => void = () => undefined;
  const coming = new Promise<object>((resolve) => {
    answer = resolve;
  });
  return { coming, answer };
}

test("whoever is signed out is told that a file goes on once they are back", async () => {
  await open(page, []);
  failure = (call) => (call.startsWith("put") ? signedOut : null);
  await choose(1, new File(["0123456789"], "Talk.mp3"));
  await screen.findByText(/^It goes on when you have signed in again/);
});

test("what is typed while a correction is on its way stays, and is not saved as if it were", async () => {
  const first = later();
  const { server } = await open(`${page}/files/5`, [text], {
    "GET /source-files/5/parts?first=0&count=1": { parts: [part(0, "Tbe hall")] },
    "PUT /source-files/5/parts/0": () => first.coming,
  });
  await screen.findByText("Tbe hall");
  fireEvent.click(button("Correct the words"));
  const field = () => screen.getByRole("textbox", { name: "Words of Page 1" });
  fireEvent.change(field(), { target: { value: "The hall" } });
  fireEvent.click(button("Save"));
  await waitFor(() => {
    expect(server.count("PUT /source-files/5/parts/0")).toBe(1);
  });
  fireEvent.change(field(), { target: { value: "The hall on Maple Street" } });
  first.answer(part(0, "The hall", { was: "Tbe hall" }));
  await waitFor(() => {
    expect(keptFor("a", 5, 0)).toMatchObject({ before: "The hall" });
  });
  expect(field()).toHaveProperty("value", "The hall on Maple Street");
  server.routes["PUT /source-files/5/parts/0"] = part(0, "The hall on Maple Street");
  await waitFor(() => {
    expect(button("Save")).toHaveProperty("disabled", false);
  });
  fireEvent.click(button("Save"));
  await waitFor(() => {
    expect(screen.queryByRole("textbox", { name: "Words of Page 1" })).toBeNull();
  });
  expect(server.bodies["PUT /source-files/5/parts/0"]).toEqual({
    ...{ before: "The hall", words: "The hall on Maple Street" },
  });
});

test("the line that is open stays open when the one before it is saved", async () => {
  const lines = [
    part(0, "We met heer", { starts_ms: 1000, ends_ms: 2000 }),
    part(1, "in the haul", { starts_ms: 65_000, ends_ms: 66_000 }),
  ];
  const first = later();
  await open(`${page}/files/7`, [recording, transcript], {
    "GET /source-files/7/parts?first=0": { parts: lines },
    "PUT /source-files/7/parts/0": () => first.coming,
  });
  await screen.findByText("in the haul");
  fireEvent.click(button("Correct the words"));
  fireEvent.click(button("We met heer"));
  const one = screen.getByRole("textbox", { name: "Words at 0:01" });
  fireEvent.change(one, { target: { value: "We met here" } });
  fireEvent.keyDown(one, { key: "Enter" });
  fireEvent.click(button("in the haul"));
  const other = () => screen.getByRole("textbox", { name: "Words at 1:05" });
  fireEvent.change(other(), { target: { value: "in the ha" } });
  first.answer({ ...lines[0], words: "We met here" });
  await screen.findByText("We met here");
  expect(other()).toHaveProperty("value", "in the ha");
});

test("pages that could not be read are said, and are read again when asked", async () => {
  const { server } = await open(page, [{ ...text, failed: 2 }], {
    "POST /source-files/5/read-again": { ...text, waiting: 2 },
  });
  await screen.findByText(/2 pages of 3 could not be read. You can also type the words yourself/);
  fireEvent.click(button("Read it again"));
  await screen.findByText(/1 of 3 pages can be searched/);
  expect(server.count("POST /source-files/5/read-again")).toBe(1);
});

test("a line that is opened again keeps what is typed in it when the first answer comes", async () => {
  const lines = [
    part(0, "We met heer", { starts_ms: 1000, ends_ms: 2000 }),
    part(1, "in the hall", { starts_ms: 65_000, ends_ms: 66_000 }),
  ];
  const first = later();
  await open(`${page}/files/7`, [recording, transcript], {
    "GET /source-files/7/parts?first=0": { parts: lines },
    "PUT /source-files/7/parts/0": () => first.coming,
  });
  await screen.findByText("in the hall");
  fireEvent.click(button("Correct the words"));
  fireEvent.click(button("We met heer"));
  const field = () => screen.getByRole("textbox", { name: "Words at 0:01" });
  fireEvent.change(field(), { target: { value: "We met here" } });
  fireEvent.keyDown(field(), { key: "Enter" });
  fireEvent.click(button("in the hall"));
  fireEvent.click(button("We met heer"));
  fireEvent.change(field(), { target: { value: "We met here on Maple Street" } });
  first.answer({ ...lines[0], words: "We met here", was: "We met heer" });
  await waitFor(() => {
    expect(keptFor("a", 7, 0)).toMatchObject({ before: "We met here" });
  });
  expect(field()).toHaveProperty("value", "We met here on Maple Street");
});
