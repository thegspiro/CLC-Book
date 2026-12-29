import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "../api";
import { fakeServer } from "../testing";
import type { Desk } from "./desks";
import { line, words } from "./sampleText";
import { useOpenPiece } from "./useOpenPiece";

const desks = vi.hoisted(() => ({ here: vi.fn(), open: vi.fn(), close: vi.fn() }));
vi.mock("./useDesks", () => ({ useDesks: () => desks }));
vi.mock("../session", async (original) => ({
  ...(await original<object>()),
  useSession: () => ({ ended: vi.fn(), hold: () => () => undefined }),
}));

const text = { type: "doc", content: [line(words("Words."))] };
const piece = { id: 3, text, editing: null };
/** One that this window still has, whose text has gone to another device since. */
const left = {
  ...{ piece, watcher: null, read: () => text },
  saver: { state: () => ({ is: "moved" }), flush: vi.fn() },
} as unknown as Desk;

beforeEach(() => {
  vi.resetAllMocks();
  desks.here.mockReturnValue(left);
});

test("a piece that this window still has is asked for like any other", async () => {
  const fresh = { ...left, saver: { ...left.saver, state: () => ({ is: "saved" }) } };
  desks.open.mockResolvedValue({ desk: fresh, back: null });
  const { result } = renderHook(() => useOpenPiece(3));
  await act(() => Promise.resolve());
  expect(desks.open).toHaveBeenCalledTimes(1);
  expect(result.current.opened).toMatchObject({ is: "open", desk: { saver: fresh.saver } });
});

test("one that another screen of this window shows is only read", async () => {
  fakeServer({ "GET /pieces/3": piece });
  desks.open.mockRejectedValue(new ApiError(409, "open_elsewhere"));
  const { result } = renderHook(() => useOpenPiece(3));
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(result.current.opened).toMatchObject({ is: "elsewhere", code: "open_elsewhere" });
  expect(left.watcher).toBeNull();
});
