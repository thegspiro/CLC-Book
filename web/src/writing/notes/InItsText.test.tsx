import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { expect, test, vi } from "vitest";
import { AttachedProvider } from "../../attached/AttachedProvider";
import type { Match, SourceFile } from "../../attached/types";
import { SessionProvider, useSession } from "../../session";
import { fakeServer, me } from "../../testing";
import { useOnce } from "../../useOnce";
import { InItsText } from "./InItsText";

const pages: SourceFile = {
  ...{ id: 5, source_id: 3, kind: "text", recording_id: null, file_name: "News.pdf" },
  ...{ extension: "pdf", bytes: 1000, first_page: 0, has_pages: true, is_ready: true },
  ...{ error: null, parts: 3, waiting: 0, failed: 0, removed: false },
  created_at: "2026-03-01T09:00:00Z",
};
const word: SourceFile = { ...pages, id: 6, file_name: "Notes.docx", has_pages: false };
const match = (n: number): Match => ({
  ...{
    n,
    last: n,
    start: 0,
    end: 5,
    starts_ms: null,
    ends_ms: null,
    before: "on ",
    words: "Maple",
    after: "",
  },
});

function SignedIn({ children }: { children: ReactNode }) {
  const { state, load } = useSession();
  useOnce(() => void load());
  return state.status === "in" ? children : null;
}

function show(files: SourceFile[], found: object) {
  const server = fakeServer({
    ...{ "GET /me": me, "GET /source-files": { files }, "POST /source-files/find": found },
  });
  const onPlace = vi.fn();
  render(
    <MemoryRouter>
      <SessionProvider>
        <SignedIn>
          <AttachedProvider>
            <InItsText source={3} onPlace={onPlace} />
          </AttachedProvider>
        </SignedIn>
      </SessionProvider>
    </MemoryRouter>,
  );
  return { server, onPlace };
}

test("a place without a printed number cannot empty the page of a footnote", async () => {
  const { onPlace } = show([pages, word], {
    total: 40,
    files: [
      { file_id: 5, count: 30, matches: [match(0), match(2)] },
      { file_id: 6, count: 10, matches: [match(1)] },
    ],
  });
  fireEvent.click(await screen.findByRole("button", { name: "Find the page by its words" }));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "maple" } });
  await screen.findByText("30 places. Only 2 are listed. More words find fewer.");
  expect(screen.getByText("has no page number.")).toBeTruthy();
  const places = screen.getAllByRole("listitem");
  expect(places.map((one) => one.querySelector("button") !== null)).toEqual([false, true]);
  fireEvent.click(places[1]?.querySelector("button") as Element);
  expect(onPlace.mock.calls).toEqual([[{ type: "page", value: "2" }]]);
});

test("nothing is offered for a text that has no pages", async () => {
  const { server } = show([word], { total: 0, files: [] });
  await waitFor(() => {
    expect(server.count("GET /source-files")).toBe(1);
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(screen.queryByRole("button")).toBeNull();
});
