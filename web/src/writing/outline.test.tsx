import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, test } from "vitest";
import { SessionProvider } from "../session";
import { fakeServer } from "../testing";
import { move, rename, undo } from "./changes";
import { OutlineProvider, useOutline } from "./outline";
import { outline, piece } from "./sample";
import { moved } from "./tree";
import type { OutlineData } from "./types";

const wrapper = ({ children }: { children: ReactNode }) => (
  <SessionProvider>
    <OutlineProvider>{children}</OutlineProvider>
  </SessionProvider>
);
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
  const { result } = renderHook(() => useOutline(), { wrapper });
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
  return { ...server, result, answer };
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
  expect(result.current.error).toContain("What you did right after that was not saved either.");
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
    "That cannot be undone, because the chapter has been written in since. Its earlier versions keep the old text.",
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
  first.result.current.notes.set("1", "Ask about the lease");
  first.unmount();
  const second = renderHook(() => useOutline(), { wrapper });
  expect(second.result.current.notes.get("1")).toBe("Ask about the lease");
  await waitFor(() => {
    expect(second.result.current.outline).not.toBeNull();
  });
});
