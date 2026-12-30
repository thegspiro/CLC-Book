import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "../api";
import { App } from "../App";
import { cafe, some, sourcesModel } from "../sources/sample";
import { fakeServer, me } from "../testing";
import { sendFile } from "../uploads/sendFile";
import { keep, keptFor } from "./kept";
import type { Part, SourceFile } from "./types";

vi.mock("../uploads/sendFile", () => ({ sendFile: vi.fn() }));
const sends = vi.mocked(sendFile);
beforeEach(() => {
  sends.mockReset();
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
  const { server, now } = await open(page, []);
  sends.mockRejectedValueOnce(new ApiError(0, "offline"));
  await choose(0, new File(["words"], "News.pdf"));
  await screen.findByText(/It is not here yet. The server cannot be reached/);
  sends.mockImplementationOnce((_purpose, _file, onProgress) => {
    onProgress(5);
    return Promise.resolve(31);
  });
  server.routes["POST /source-files"] = { error: "unavailable", status: 503 };
  fireEvent.click(button("Try again"));
  await screen.findByText(/It is not here yet. The server is not ready/);
  const first = server.bodies["POST /source-files"] as { key: string };
  expect(first).toMatchObject({ source_id: cafe.id, kind: "text", upload_id: 31 });
  now.files = [text];
  server.routes["POST /source-files"] = text;
  fireEvent.click(button("Try again"));
  await screen.findByRole("link", { name: "News.pdf" });
  // The file is there already, so only the last step is done again, with the same key.
  expect(sends).toHaveBeenCalledTimes(2);
  expect(server.bodies["POST /source-files"]).toEqual(first);
  expect(screen.queryByRole("progressbar")).toBeNull();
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
  expect(sends).not.toHaveBeenCalled();
});

test("sending can be stopped", async () => {
  await open(page, []);
  let its: AbortSignal | undefined;
  sends.mockImplementationOnce((_purpose, _file, _onProgress, signal) => {
    its = signal;
    return new Promise(() => undefined);
  });
  await choose(1, new File(["x"], "Talk.mp3"));
  await screen.findByRole("progressbar", { name: "Talk.mp3" });
  fireEvent.click(button("Stop"));
  expect(its?.aborted).toBe(true);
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
    ...{ n: 1, last: 2, start: 3, end: 9, starts_ms: null },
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
