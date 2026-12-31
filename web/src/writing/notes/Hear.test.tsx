import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, test, vi } from "vitest";
import { AttachedProvider } from "../../attached/AttachedProvider";
import type { Passage, SourceFile } from "../../attached/types";
import { SessionProvider, useSession } from "../../session";
import { fakeServer, me } from "../../testing";
import { useOnce } from "../../useOnce";
import { Hear } from "./Hear";

const recording: SourceFile = {
  ...{ id: 6, source_id: 2, kind: "recording", recording_id: null, file_name: "Talk.mp3" },
  ...{ extension: "mp3", bytes: 1_200_000, first_page: 1, has_pages: false, is_ready: true },
  ...{ error: null, parts: 0, waiting: 0, failed: 0, removed: false },
  created_at: "2026-03-01T09:00:00Z",
};
const passage: Passage = {
  ...{ id: 3, file_id: 6, starts: 60, ends: 75, words: "We met here", note: "Ask Zoë" },
  ...{ words_at: "2026-03-01T09:00:00Z", now: null, removed: false, can_remove: true },
};

function In({ children }: { children: ReactNode }) {
  const { state, load } = useSession();
  useOnce(() => void load());
  return state.status === "in" ? <AttachedProvider>{children}</AttachedProvider> : null;
}
function hear(value: string, files = [recording], passages = [passage]) {
  const server = fakeServer({
    ...{ "GET /me": me, "GET /source-files": { files } },
    ...{ "GET /source-passages?source_id=2": { passages } },
  });
  render(
    <MemoryRouter>
      <SessionProvider>
        <In>
          <Hear source={2} locator={{ type: "time", value }} />
        </In>
      </SessionProvider>
    </MemoryRouter>,
  );
  return server;
}

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
});

test("a footnote shows what was kept of its passage, and stops at its end", async () => {
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockReturnValue();
  hear("1:00–1:15");
  expect(await screen.findByText("We met here")).toBeTruthy();
  expect(screen.getByLabelText("Your notes")).toHaveProperty("value", "Ask Zoë");
  fireEvent.click(screen.getByRole("button", { name: "Play 1:00–1:15" }));
  await screen.findByRole("button", { name: "Stop" });
  const audio = document.querySelector("audio") as HTMLAudioElement;
  expect(audio.currentTime).toBe(57);
  audio.currentTime = 74.9;
  fireEvent.timeUpdate(audio);
  expect(pause).not.toHaveBeenCalled();
  audio.currentTime = 75.1;
  fireEvent.timeUpdate(audio);
  expect(pause).toHaveBeenCalledOnce();
});

test("with other times, the words are kept anew and the notes are copied", async () => {
  const server = hear("1:02–1:20");
  const made = { ...passage, id: 4, starts: 62, ends: 80, words: "We met there" };
  server.routes["POST /source-passages"] = made;
  expect(await screen.findByText("Your notes from 1:00–1:15 are copied to it.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Keep the words and add notes" }));
  expect(await screen.findByText("We met there")).toBeTruthy();
  expect(server.bodies["POST /source-passages"]).toMatchObject({
    ...{ file_id: 6, starts: 62, ends: 80, note_of: 3 },
  });
});

test("a time without an end plays as before, and says how to keep the words", async () => {
  hear("1:00");
  expect(await screen.findByText(/^Type the end as well, such as 1:00–1:30/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Play from 1:00" })).toBeTruthy();
});

test("an end before the start keeps nothing", async () => {
  hear("1:15–1:00");
  expect(await screen.findByText(/^It ends before it begins/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Play from 1:15" })).toBeTruthy();
});

test("without the recording, what was kept of it is still there", async () => {
  hear("1:00–1:15", []);
  expect(await screen.findByText("We met here")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Play/ })).toBeNull();
});

test("notes that are not saved yet come along to other times", async () => {
  const first = hear("1:00–1:15");
  fireEvent.change(await screen.findByLabelText("Your notes"), {
    target: { value: "Ask Zoë and" },
  });
  expect(first.bodies["PUT /source-passages/3/note"]).toBeUndefined();
  cleanup();
  const server = hear("1:02–1:20");
  server.routes["POST /source-passages"] = { ...passage, id: 4, starts: 62, ends: 80 };
  fireEvent.click(await screen.findByRole("button", { name: "Keep the words and add notes" }));
  expect(await screen.findByLabelText("Your notes")).toHaveProperty("value", "Ask Zoë and");
  expect(screen.getByRole("button", { name: "Save the notes" })).toBeTruthy();
});

test("of two recordings, the one without a passage can be kept as well", async () => {
  const second = { ...recording, id: 8, file_name: "Part 2.mp3" };
  const server = hear("1:00–1:15", [recording, second]);
  server.routes["POST /source-passages"] = {
    ...{ ...passage, id: 4, file_id: 8, words: "We went home", note: "" },
  };
  const keep = await screen.findByRole("button", {
    name: "Keep the words of Part 2.mp3 and add notes",
  });
  expect(screen.queryByRole("button", { name: /words of Talk.mp3/ })).toBeNull();
  fireEvent.click(keep);
  expect(await screen.findByText("We went home")).toBeTruthy();
  expect(server.bodies["POST /source-passages"]).toMatchObject({ file_id: 8, note_of: null });
});

test("one that was kept of the transcript is that of its recording as well", async () => {
  const transcript: SourceFile = { ...recording, id: 7, kind: "transcript", recording_id: 6 };
  hear("1:00–1:15", [recording, transcript], [{ ...passage, file_id: 7 }]);
  expect(await screen.findByText("We met here")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Keep the words/ })).toBeNull();
});
