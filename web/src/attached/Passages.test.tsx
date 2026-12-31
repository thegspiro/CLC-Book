import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../App";
import { cafe, some, sourcesModel } from "../sources/sample";
import { fakeServer, me } from "../testing";
import { carried } from "./carried";
import type { Part, Passage, SourceFile } from "./types";
import { rangeOver, rangeWords, timesIn } from "./words";

const site = { public_origin: "https://book.example.org" };
const recording: SourceFile = {
  ...{ id: 6, source_id: cafe.id, kind: "recording", recording_id: null, file_name: "Talk.mp3" },
  ...{ extension: "mp3", bytes: 1_200_000, first_page: 1, has_pages: false, is_ready: true },
  ...{ error: null, parts: 0, waiting: 0, failed: 0, removed: false },
  created_at: "2026-03-01T09:00:00Z",
};
const transcript: SourceFile = {
  ...{ ...recording, id: 7, kind: "transcript", file_name: "Talk.srt", extension: "srt" },
  ...{ recording_id: 6, parts: 3 },
};
const line = (n: number, words: string, starts_ms: number, ends_ms: number): Part => ({
  ...{ n, words, was: null, starts_ms, ends_ms, scan: null },
});
const lines = [
  line(0, "We met here", 1_200, 4_000),
  line(1, "in the hall", 4_000, 7_300),
  line(2, "on Maple Street", 9_000, 12_000),
];
const passage: Passage = {
  ...{ id: 3, file_id: 6, starts: 1, ends: 8, words: "We met here\nin the hall" },
  ...{ words_at: "2026-03-01T09:00:00Z", now: null, note: "Ask Zoë", removed: false },
  can_remove: true,
};
const LIST = `GET /source-passages?source_id=${cafe.id}`;

let audio: { time: number; paused: boolean };
beforeEach(() => {
  audio = { time: 0, paused: true };
  const media = HTMLMediaElement.prototype;
  vi.spyOn(media, "play").mockImplementation(() => {
    audio.paused = false;
    return Promise.resolve();
  });
  vi.spyOn(media, "pause").mockImplementation(() => {
    audio.paused = true;
  });
  vi.spyOn(media, "currentTime", "get").mockImplementation(() => audio.time);
  vi.spyOn(media, "currentTime", "set").mockImplementation((to) => {
    audio.time = to;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  document.getSelection()?.removeAllRanges();
});

async function open(files: SourceFile[], passages: Passage[], more: Record<string, object> = {}) {
  history.replaceState(null, "", `/sources/${cafe.id}/files/6`);
  const server = fakeServer({
    ...{ "GET /me": me, ...sourcesModel(some).routes, "GET /source-files": { files } },
    ...{ "GET /source-files/7/parts?first=0": { parts: lines }, [LIST]: { passages } },
    ...more,
  });
  render(<App origin={site.public_origin} site={site} />);
  await screen.findByRole("button", { name: "Start here" });
  return server;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
/** The player has come so far. */
function plays(second: number) {
  audio.time = second;
  fireEvent.timeUpdate(document.querySelector("audio") as Element);
}
function select(from: number, to: number, end = 3) {
  const text = (n: number) =>
    document.querySelector(`[data-line="${n}"] .attached-line`)?.firstChild as Text;
  act(() => {
    document.getSelection()?.setBaseAndExtent(text(from), 1, text(to), end);
    document.dispatchEvent(new Event("selectionchange"));
  });
}

test.each([
  ["12:34–13:10", 754, 790],
  ["12:34 - 13:10", 754, 790],
  ["1:02:03 to 1:02:04", 3723, 3724],
  ["12:34", 754, null],
  ["12:34–13", 754, null],
  ["12:34–13:10, and later", 754, null],
  ["at 12:34‑13:10.", 754, 790],
])("“%s” begins at %i and ends at %s", (words, starts, ends) => {
  expect(timesIn(words)).toEqual({ starts, ends });
});

test("a passage has whole seconds with all of its words in them", () => {
  expect(rangeOver(1_200, 7_300)).toEqual({ starts: 1, ends: 8 });
  expect(rangeOver(5_000, 5_000)).toEqual({ starts: 5, ends: 6 });
  expect(rangeOver(5_000, null)).toBeNull();
  expect(rangeWords({ starts: 3_599, ends: 3_601 })).toBe("59:59–1:00:01");
});

test("the lines that are selected are cited from start to end, and kept", async () => {
  const server = await open([recording, transcript], [], { "POST /source-passages": passage });
  await screen.findByText("We met here");
  select(0, 1);
  fireEvent.click(button("Cite 0:01–0:08"));
  expect(carried(me.user_key)?.locator).toEqual({ type: "time", value: "0:01–0:08" });
  // It is told with it, and what was kept is there to write about.
  await screen.findByText(/^Ready to cite: 0:01–0:08/);
  expect(server.bodies["POST /source-passages"]).toMatchObject({
    ...{ file_id: 6, starts: 1, ends: 8, note_of: null },
  });
  expect(await screen.findByLabelText("Your notes")).toHaveProperty("value", "Ask Zoë");
  // Up to where the next line begins, with nothing of it.
  select(0, 2, 0);
  expect(screen.queryByRole("button", { name: "Cite 0:01–0:12" })).toBeNull();
  select(0, 2, 1);
  expect(button("Cite 0:01–0:12")).toBeTruthy();
});

test("what cannot be kept is cited all the same", async () => {
  await open([recording, transcript], [], {
    "POST /source-passages": { error: "unavailable", status: 503 },
  });
  await screen.findByText("We met here");
  select(2, 2);
  fireEvent.click(button("Cite 0:09–0:12"));
  await screen.findByText(/could not be kept with it/);
  expect(carried(me.user_key)?.locator?.value).toBe("0:09–0:12");
});

test("a start and an end are marked while listening, without a transcript", async () => {
  const its = { ...passage, starts: 61, ends: 71, words: "", note: "" };
  const server = await open([recording], [], { "POST /source-passages": its });
  plays(61.7);
  fireEvent.click(button("Start here"));
  expect(screen.getByLabelText("Start")).toHaveProperty("value", "1:01");
  // It has no end yet, so there is nothing to cite.
  expect(screen.queryByRole("button", { name: /^Cite/ })).toBeNull();
  plays(70.2);
  fireEvent.click(button("End here"));
  expect(button("Cite 1:01–1:11")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("End"), { target: { value: "1:00" } });
  expect(screen.getByRole("alert").textContent).toMatch(/^Type two times/);
  expect(screen.queryByRole("button", { name: "Save the passage" })).toBeNull();
  fireEvent.change(screen.getByLabelText("End"), { target: { value: "1:11" } });
  fireEvent.click(button("Hear it"));
  expect(audio).toEqual({ time: 61, paused: false });
  plays(70.9);
  expect(audio.paused).toBe(false);
  plays(71.1);
  expect(audio.paused).toBe(true);
  fireEvent.click(button("Save the passage"));
  await screen.findByText(/^There is no transcript of this part/);
  expect(server.bodies["POST /source-passages"]).toMatchObject({ starts: 61, ends: 71 });
  expect(screen.queryByLabelText("Start")).toBeNull();
});

test("notes are saved, and what somebody else wrote meanwhile is not lost", async () => {
  const server = await open([recording, transcript], [passage]);
  fireEvent.click(await screen.findByText("1 passage with your notes"));
  const field = () => screen.getByLabelText<HTMLTextAreaElement>("Your notes");
  fireEvent.change(field(), { target: { value: "Ask Zoë and Lee" } });
  server.routes["PUT /source-passages/3/note"] = { error: "note_changed", status: 409 };
  server.routes[LIST] = { passages: [{ ...passage, note: "Asked her" }] };
  fireEvent.click(button("Save the notes"));
  await screen.findByText("Asked her");
  expect(field().value).toBe("Ask Zoë and Lee");
  server.routes["PUT /source-passages/3/note"] = { ...passage, note: "Ask Zoë and Lee" };
  fireEvent.click(button("Save the notes"));
  await waitFor(() => {
    expect(screen.queryByRole("button", { name: "Save the notes" })).toBeNull();
  });
  expect(server.bodies["PUT /source-passages/3/note"]).toEqual({
    ...{ before: "Asked her", note: "Ask Zoë and Lee" },
  });
});

test("notes that were typed and not saved are there again", async () => {
  await open([recording, transcript], [passage]);
  fireEvent.click(await screen.findByText("1 passage with your notes"));
  fireEvent.change(screen.getByLabelText("Your notes"), { target: { value: "Half a tho" } });
  cleanup();
  await open([recording, transcript], [passage]);
  fireEvent.click(await screen.findByText("1 passage with your notes"));
  expect(screen.getByLabelText("Your notes")).toHaveProperty("value", "Half a tho");
  fireEvent.click(button("Undo the changes"));
  expect(screen.getByLabelText("Your notes")).toHaveProperty("value", "Ask Zoë");
});

test("a copy says when the transcript was corrected, and is copied again when asked", async () => {
  const now = "We met here\nin the old hall";
  await open([recording, transcript], [{ ...passage, now }], {
    "POST /source-passages/3/copy-words": { ...passage, words: now },
  });
  fireEvent.click(await screen.findByText("1 passage with your notes"));
  expect(screen.getByText(/in the old hall/)).toBeTruthy();
  fireEvent.click(button("Update the copy"));
  await waitFor(() => {
    expect(screen.queryByText(/was corrected after/)).toBeNull();
  });
  expect(screen.getByText(/in the old hall/)).toBeTruthy();
});

test("one is played to its end, removed, and put back", async () => {
  await open([recording, transcript], [passage, { ...passage, id: 4, file_id: 99 }], {
    "POST /source-passages/3/remove": { ...passage, removed: true },
    "POST /source-passages/3/put-back": passage,
  });
  fireEvent.click(await screen.findByText("1 passage with your notes")); // not that of the other
  const its = within(
    screen.getByRole("heading", { name: "0:01–0:08" }).closest("li") as HTMLElement,
  );
  fireEvent.click(its.getByRole("button", { name: "Play 0:01–0:08" }));
  expect(audio).toEqual({ time: 1, paused: false });
  // Somebody moves on, so it goes on from there.
  audio.time = 60;
  fireEvent.seeking(document.querySelector("audio") as Element);
  plays(61);
  expect(audio.paused).toBe(false);
  fireEvent.click(its.getByRole("button", { name: "Remove 0:01–0:08" }));
  fireEvent.click(await its.findByRole("button", { name: "Put it back" }));
  await its.findByRole("button", { name: "Remove 0:01–0:08" });
});

test("one that was removed earlier is below the others, and can be put back", async () => {
  await open([recording, transcript], [passage, { ...passage, id: 4, starts: 2, removed: true }], {
    "POST /source-passages/4/put-back": { ...passage, id: 4, starts: 2 },
  });
  fireEvent.click(await screen.findByText("1 passage with your notes"));
  fireEvent.click(screen.getByText("1 removed passage"));
  fireEvent.click(button("Put it back"));
  await screen.findByText("2 passages with your notes");
  expect(screen.queryByText("1 removed passage")).toBeNull();
});

test("a passage tells of a line that was corrected on the same page", async () => {
  const server = await open([recording, transcript], [passage], {
    "PUT /source-files/7/parts/1": { ...line(1, "in the old hall", 4_000, 7_300), was: "x" },
  });
  fireEvent.click(await screen.findByText("1 passage with your notes"));
  fireEvent.click(button("Correct the words"));
  fireEvent.click(button("in the hall"));
  fireEvent.change(screen.getByLabelText("Words at 0:04"), {
    target: { value: "in the old hall" },
  });
  server.routes[LIST] = { passages: [{ ...passage, now: "We met here\nin the old hall" }] };
  fireEvent.click(button("Save"));
  await screen.findByText(/was corrected after this was copied/);
});

test("an end before the start is said to be wrong, and one in the same second is not", async () => {
  await open([recording], []);
  plays(300.2);
  fireEvent.click(button("Start here"));
  plays(120);
  fireEvent.click(button("End here"));
  expect(screen.getByLabelText("End")).toHaveProperty("value", "2:00");
  expect(screen.getByRole("alert").textContent).toMatch(/^Type two times/);
  fireEvent.click(button("Start here"));
  fireEvent.click(button("End here"));
  expect(button("Cite 2:00–2:01")).toBeTruthy();
});

test("an end after that of the recording is said to be wrong", async () => {
  await open([recording], []);
  const player = document.querySelector("audio") as HTMLAudioElement;
  Object.defineProperty(player, "duration", { value: 90.4 });
  fireEvent.durationChange(player);
  plays(80);
  fireEvent.click(button("Start here"));
  plays(90.4);
  fireEvent.click(button("End here"));
  expect(button("Cite 1:20–1:31")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("End"), { target: { value: "99:00" } });
  expect(screen.getByRole("alert").textContent).toMatch(/The recording ends at 1:31\.$/);
});

test("what is marked while the one before is saved stays", async () => {
  const server = await open([recording], []);
  plays(10);
  fireEvent.click(button("Start here"));
  plays(20);
  fireEvent.click(button("End here"));
  let answer: () => void = () => undefined;
  const answered = new Promise<Passage>((resolve) => {
    answer = () => {
      resolve({ ...passage, starts: 10, ends: 20 });
    };
  });
  server.routes["POST /source-passages"] = () => answered;
  fireEvent.click(button("Save the passage"));
  plays(30);
  fireEvent.click(button("Start here"));
  answer();
  await screen.findByText("1 passage with your notes");
  expect(screen.getByLabelText("Start")).toHaveProperty("value", "0:30");
});
