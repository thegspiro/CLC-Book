import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test } from "vitest";
import { SessionProvider } from "../session";
import { fakeServer } from "../testing";
import { addPiece, move, rename, undo } from "./changes";
import { OutlineProvider, useOutline } from "./outline";
import { unsaved } from "./unsaved";
import { outline, piece } from "./sample";
import { moved } from "./tree";
import type { OutlineData } from "./types";

const wrapper = ({ children }: { children: ReactNode }) => (
  <SessionProvider>
    <OutlineProvider>{children}</OutlineProvider>
  </SessionProvider>
);
afterEach(() => {
  unsaved.clear();
});

const chapter = (id: number, title: string) => piece(id, title, [], { kind: "chapter" });
const start = () => outline({ body: [chapter(1, "One"), chapter(2, "Two"), chapter(3, "Three")] });
const titles = (o: OutlineData | null) => o?.body.map((entry) => entry.title).join(" ");
const toEnd = (id: number, title: string) => move({ piece_id: id }, { place: "body" }, title);
const refused = { error: "not_possible", status: 409 };

/** A server that answers each move when it is told to. */
async function open() {
  let now = start();
  const waiting: ((answer?: object) => void)[] = [];
  const server = fakeServer({
    "GET /outline": () => now,
    "POST /outline/move": async (body) => {
      const refusal = await new Promise<object | undefined>((resolve) => waiting.push(resolve));
      if (refusal !== undefined) return refusal;
      const { item, to } = body as {
        item: { piece_id: number };
        to: { place: "body" };
      };
      now = moved(now, item, to) ?? now;
      return now;
    },
  });
  const { result, unmount } = renderHook(() => useOutline(), { wrapper });
  await waitFor(() => {
    expect(result.current.outline).not.toBeNull();
  });
  const answer = async (refusal?: object) => {
    await waitFor(() => {
      expect(waiting).toHaveLength(1);
    });
    await act(async () => {
      waiting.shift()?.(refusal);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  return { ...server, result, answer, unmount };
}

test("a change shows at once, and the next one is sent when the first is answered", async () => {
  const { result, answer, count } = await open();
  act(() => {
    void result.current.change(toEnd(1, "One"));
    void result.current.change(toEnd(2, "Two"));
  });
  expect(titles(result.current.outline)).toBe("Three One Two");
  expect(result.current.busy).toBe(true);
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(count("POST /outline/move")).toBe(1);
  await answer();
  expect(titles(result.current.outline)).toBe("Three One Two");
  await waitFor(() => {
    expect(count("POST /outline/move")).toBe(2);
  });
  await answer();
  expect(titles(result.current.outline)).toBe("Three One Two");
  expect(result.current.busy).toBe(false);
});

test("a refused change goes back and says why, and the next one is still made", async () => {
  const { result, answer, count } = await open();
  let first: Promise<unknown> = Promise.resolve();
  act(() => {
    first = result.current.change(toEnd(1, "One"));
    void result.current.change(toEnd(2, "Two"));
  });
  await answer(refused);
  expect(await first).toBeNull();
  expect(count("GET /outline")).toBe(2);
  expect(result.current.error).toMatch(/^“One” was not moved\. That cannot be done here/);
  await answer();
  expect(titles(result.current.outline)).toBe("One Three Two");
});

test("with no connection, what waits is not sent, and that is said", async () => {
  const { result, answer, count } = await open();
  act(() => {
    void result.current.change(toEnd(1, "One"));
    void result.current.change(toEnd(2, "Two"));
  });
  await answer({ error: "unavailable", status: 503 });
  await waitFor(() => {
    expect(result.current.busy).toBe(false);
  });
  expect(count("POST /outline/move")).toBe(1);
  expect(titles(result.current.outline)).toBe("One Two Three");
  expect(result.current.error).toMatch(/^“One” was not moved\. .*“Two” was not moved\.$/);
  // The next change clears it.
  act(() => {
    void result.current.change(toEnd(1, "One"));
  });
  expect(result.current.error).toBeNull();
  await answer();
});

test("a new title that was not saved is in the message", async () => {
  const { result, routes } = await open();
  routes["PATCH /outline/items"] = { error: "busy", status: 503 };
  await act(async () => {
    await result.current.change(rename({ piece_id: 1 }, "Beginnings"));
  });
  expect(result.current.error).toMatch(/^The new title “Beginnings” was not saved\./);
});

test("undo sends the step it shows, and explains when it cannot", async () => {
  const { result, routes, bodies } = await open();
  const step = { id: 7, code: "split" } as const;
  routes["GET /outline"] = { ...start(), can_undo: step };
  routes["POST /outline/undo"] = { error: "changed_since", status: 409 };
  await act(async () => {
    await result.current.change(undo(step));
  });
  expect(bodies["POST /outline/undo"]).toEqual({ step_id: 7 });
  expect(result.current.error).toBe(
    "That cannot be undone, because the chapter has been written in since, and neither can any step before it. Its earlier versions keep the old text.",
  );
  routes["GET /outline"] = { ...start(), can_undo: { id: 8, code: "move" } };
  await act(async () => {
    await result.current.change(undo(step));
  });
  expect(result.current.error).toContain("in another window");
});

test("a note being written is still there after signing out and in", async () => {
  fakeServer({ "GET /outline": start() });
  const first = renderHook(() => useOutline(), { wrapper });
  await waitFor(() => {
    expect(first.result.current.outline).not.toBeNull();
  });
  first.result.current.drafts.notes.set("1", "Ask about the lease");
  first.unmount();
  const second = renderHook(() => useOutline(), { wrapper });
  expect(second.result.current.drafts.notes.get("1")).toBe("Ask about the lease");
  await waitFor(() => {
    expect(second.result.current.outline).not.toBeNull();
  });
});

const newChapter = (title: string) => addPiece({ kind: "chapter", place: "body" }, title);
const lost = { error: "unavailable", status: 504 };
const added = () => ({
  ...start(),
  body: [...start().body, chapter(4, "Four")],
  can_undo: { id: 9, code: "add" } as const,
});

test("a change that was made although its answer was lost counts as made", async () => {
  const { result, routes, count } = await open();
  routes["POST /outline/pieces"] = () => {
    routes["GET /outline"] = added();
    return lost;
  };
  routes["PATCH /outline/items"] = added();
  let outcome: unknown;
  await act(async () => {
    const first = result.current.change(newChapter("Four"));
    void result.current.change(rename({ piece_id: 1 }, "Uno"));
    outcome = await first;
  });
  expect(outcome).not.toBeNull();
  expect(result.current.error).toBeNull();
  // The connection is back, so what waited is sent.
  await waitFor(() => {
    expect(count("PATCH /outline/items")).toBe(1);
  });
});

test("a chapter of the same name from before does not count as this one", async () => {
  const { result, routes } = await open();
  routes["POST /outline/pieces"] = lost;
  await act(async () => {
    expect(await result.current.change(newChapter("One"))).toBeNull();
  });
  expect(result.current.error).toMatch(/^“One” was not added\./);
});

test("with no way to tell, it says so, and the same again is not made twice", async () => {
  const { result, routes, count } = await open();
  routes["POST /outline/pieces"] = lost;
  routes["GET /outline"] = lost;
  await act(async () => {
    expect(await result.current.change(newChapter("Four"))).toBeNull();
  });
  expect(result.current.error).toMatch(/^“Four” may not have been added\./);
  expect(result.current.uncertain).toBe(true);
  // Still no connection: nothing is sent blindly.
  await act(async () => {
    expect(await result.current.change(newChapter("Four"))).toBeNull();
  });
  expect(count("POST /outline/pieces")).toBe(1);
  routes["GET /outline"] = added();
  let outcome: unknown;
  await act(async () => {
    outcome = await result.current.change(newChapter("Four"));
  });
  expect(outcome).not.toBeNull();
  expect(count("POST /outline/pieces")).toBe(1);
  expect(result.current.error).toBeNull();
});

test("looking again settles what was not certain", async () => {
  const { result, routes } = await open();
  routes["POST /outline/pieces"] = lost;
  routes["GET /outline"] = lost;
  await act(async () => {
    await result.current.change(newChapter("Four"));
  });
  routes["GET /outline"] = start();
  await act(() => result.current.reload());
  expect(result.current.uncertain).toBe(false);
  expect(result.current.error).toMatch(/^“Four” was not added\./);
});

test("looking again leaves what else went wrong", async () => {
  for (const [found, first] of [
    [start(), "“Four” was not added. "],
    [added(), ""],
  ] as const) {
    const { result, routes, unmount } = await open();
    routes["POST /outline/pieces"] = lost;
    routes["GET /outline"] = lost;
    await act(async () => {
      const both = [newChapter("Four"), rename({ piece_id: 2 }, "A better name")];
      await Promise.all(both.map((one) => result.current.change(one)));
    });
    expect(result.current.error).toMatch(
      /“Four” may not .*The new title “A better name” was not saved\.$/,
    );
    routes["GET /outline"] = found;
    await act(() => result.current.reload());
    expect(result.current.error).toBe(`${first}The new title “A better name” was not saved.`);
    unmount();
  }
});

test("new words that were dropped are named, also after signing in again", async () => {
  const { result, answer, routes, unmount } = await open();
  act(() => {
    void result.current.change(toEnd(1, "One"));
    void result.current.change(rename({ piece_id: 2 }, "A better name"));
  });
  await answer({ error: "not_signed_in", status: 401 });
  unmount();
  routes["GET /outline"] = start();
  const again = renderHook(() => useOutline(), { wrapper });
  await waitFor(() => {
    expect(again.result.current.outline).not.toBeNull();
  });
  expect(again.result.current.error).toContain("“One” was not moved.");
  expect(again.result.current.error).toContain("The new title “A better name” was not saved.");
});
