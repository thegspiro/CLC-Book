import { act, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { forgetLooks, keepLook } from "../exports/lookDrafts";
import { SessionProvider, useSession } from "../session";
import { NewerSite } from "./NewerSite";

const words = "A newer version of the site is ready.";
const saved = vi.hoisted(() => ({ isAll: true }));
vi.mock("../writing/useDesks", () => ({ isAllSaved: () => saved.isAll }));

/** In two steps, as what the page does with an answer begins only after the first. */
const settle = async (ms: number) => {
  await act(() => vi.advanceTimersByTimeAsync(0));
  await act(() => vi.advanceTimersByTimeAsync(ms));
};
const MINUTE = 60_000;
const reload = vi.fn();
let answer: () => Response;
const asked = vi.fn((url: string, init: RequestInit) => {
  expect([url, init.cache]).toEqual(["/build.json", "no-store"]);
  return Promise.resolve().then(answer);
});
const shownAgain = () => document.dispatchEvent(new Event("visibilitychange"));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", asked);
  asked.mockClear();
  reload.mockClear();
  saved.isAll = true;
  answer = () => Response.json({ build: "new" });
  document.head.insertAdjacentHTML("beforeend", '<meta name="build" content="old">');
});
afterEach(() => {
  vi.useRealTimers();
  forgetLooks();
  document.querySelector("meta[name=build]")?.remove();
});

test("it is asked for slowly, and when the page is shown again, but not for every such time", async () => {
  answer = () => Response.json({ build: "old" });
  render(<NewerSite reload={reload} />, { wrapper: SessionProvider });
  await settle(29 * MINUTE);
  expect(asked).toHaveBeenCalledTimes(0); // it has only just been loaded
  await settle(MINUTE);
  expect(asked).toHaveBeenCalledTimes(1);
  shownAgain();
  expect(asked).toHaveBeenCalledTimes(1);
  await settle(2 * MINUTE);
  shownAgain();
  shownAgain();
  expect(asked).toHaveBeenCalledTimes(2);
  await settle(MINUTE);
  expect(screen.queryByText(words)).toBeNull();
});

test("it is said in a pause, when everything is saved, and nothing is loaded by itself", async () => {
  saved.isAll = false;
  render(<NewerSite reload={reload} />, { wrapper: SessionProvider });
  await settle(2 * MINUTE);
  shownAgain();
  await settle(MINUTE);
  expect(screen.queryByText(words)).toBeNull();
  saved.isAll = true;
  await settle(2_000);
  expect(screen.getByText(words)).toBeTruthy();
  // Someone writes: it is gone at once, and stays away until there is a pause again.
  fireEvent.input(document.body);
  expect(screen.queryByText(words)).toBeNull();
  await settle(5_000);
  expect(screen.queryByText(words)).toBeNull();
  await settle(10_000);
  expect(reload).not.toHaveBeenCalled();
  // Something came between, and is not saved.
  saved.isAll = false;
  fireEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect(reload).not.toHaveBeenCalled();
  expect(screen.queryByText(words)).toBeNull();
  saved.isAll = true;
  await settle(12_000);
  fireEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect(reload).toHaveBeenCalledTimes(1);
});

test("not while another screen has changes that are saved with a button", async () => {
  let isChanged = true;
  function Look() {
    const { hold } = useSession();
    useEffect(() => hold(() => isChanged, { byHand: true }), [hold]);
    return null;
  }
  render(
    <SessionProvider>
      <Look />
      <NewerSite reload={reload} />
    </SessionProvider>,
  );
  await settle(MINUTE);
  shownAgain();
  await settle(30_000);
  expect(screen.queryByText(words)).toBeNull();
  isChanged = false;
  await settle(1_000);
  expect(screen.getByText(words)).toBeDefined();
  // Changed again, just before the press.
  isChanged = true;
  fireEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect(reload).not.toHaveBeenCalled();
});

test("not while a look that someone has not saved waits for them", async () => {
  keepLook("other", { title: "Mine alone" });
  render(<NewerSite reload={reload} />, { wrapper: SessionProvider });
  await settle(MINUTE);
  shownAgain();
  await settle(30_000);
  expect(screen.queryByText(words)).toBeNull();
  forgetLooks();
  await settle(1_000);
  expect(screen.getByText(words)).toBeDefined();
});

test("once closed it is not said again of the same version", async () => {
  render(<NewerSite reload={reload} />, { wrapper: SessionProvider });
  const look = async () => {
    await settle(2 * MINUTE);
    shownAgain();
    await settle(MINUTE);
  };
  await look();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await look();
  expect(screen.queryByText(words)).toBeNull();
  answer = () => Response.json({ build: "newer still" });
  await look();
  expect(screen.getByText(words)).toBeTruthy();
});

test("not over another notice or a question", async () => {
  document.body.insertAdjacentHTML("beforeend", '<dialog open id="other"></dialog>');
  render(<NewerSite reload={reload} />, { wrapper: SessionProvider });
  await settle(30 * MINUTE);
  await settle(MINUTE);
  expect(screen.queryByText(words)).toBeNull();
  document.getElementById("other")?.remove();
  await settle(2_000);
  expect(screen.getByText(words)).toBeTruthy();
});

test.each([
  ["no connection", () => Promise.reject(new Error("offline")) as unknown as Response],
  // An older site has no such file, and answers with its page.
  ["the page itself", () => new Response("<!doctype html>")],
  ["something else", () => Response.json({ other: 1 })],
  ["nothing", () => Response.json(null)],
  ["an error", () => Response.json({ build: "new" }, { status: 503 })],
])("an answer that says nothing changes nothing: %s", async (_, given) => {
  answer = given;
  render(<NewerSite reload={reload} />, { wrapper: SessionProvider });
  await settle(30 * MINUTE);
  await settle(MINUTE);
  expect(asked).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(words)).toBeNull();
});

test("a page that has no id, as while it is developed, never asks", async () => {
  document.querySelector("meta[name=build]")?.remove();
  render(<NewerSite reload={reload} />, { wrapper: SessionProvider });
  await settle(2 * MINUTE);
  shownAgain();
  await settle(60 * MINUTE);
  expect(asked).not.toHaveBeenCalled();
});
