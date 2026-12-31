import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "../api";
import { me } from "../testing";
import { Queue } from "./queue";
import { file, serve, signedOut } from "./sample";
import { useUploads } from "./useUploads";

interface State {
  status: string;
  expired?: string;
}
const session = vi.hoisted(() => ({
  state: ((): State => ({ status: "in" }))(),
  ended: vi.fn(),
  hold: vi.fn(),
}));
vi.mock("../session", async (original) => ({
  ...(await original<object>()),
  useSession: () => session,
  useMe: () => me,
}));
const queues = vi.hoisted((): { now: unknown } => ({ now: null }));
vi.mock("./queue", async (original) => ({
  ...(await original<object>()),
  uploadsFor: () => queues.now,
}));

const letGo = vi.fn();
beforeEach(() => {
  session.state = { status: "in" };
  session.hold.mockReturnValue(letGo);
});
afterEach(() => {
  vi.clearAllMocks();
});

const asksBeforeLeaving = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

test("goes on when the person has signed in again, and keeps the page until it is done", async () => {
  let failure: ApiError | null = signedOut;
  const queue = new Queue(serve(() => failure).server);
  queues.now = queue;
  const { result, rerender } = renderHook(() => useUploads());
  expect(asksBeforeLeaving()).toBe(false);
  act(() => {
    queue.add("scan", [file("a")]);
  });
  expect(asksBeforeLeaving()).toBe(true);
  expect(session.hold).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => {
    expect(session.ended).toHaveBeenCalledWith("not_signed_in");
  });
  session.state = { status: "in", expired: "ask" };
  rerender();
  expect(result.current.files[0]?.is).toBe("held");
  failure = null;
  session.state = { status: "in" };
  rerender();
  await vi.waitFor(() => {
    expect(result.current.files[0]?.is).toBe("done");
  });
  expect(letGo).toHaveBeenCalledTimes(1);
  expect(asksBeforeLeaving()).toBe(false);
});
