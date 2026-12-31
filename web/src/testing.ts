/** Helpers for the unit tests: a stand-in server, device, and dialog. */

import { cleanup, configure, getConfig, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { browser, onlyHere } from "./writing/browser";
import { memoryDrafts } from "./writing/drafts";
import { restores } from "./writing/restores";
import { typedAhead } from "./writing/typedAhead";

// What a test waited for can be on the screen before its effects have run: the focus is not yet
// where it goes, and no listener is there. React runs them in a turn of its own, which is late on
// a busy machine. So whoever waited goes on after that turn. Kept here, as a test may stop the clock.
const before = getConfig();
const nextTurn = setImmediate;
configure({
  asyncWrapper: (wait) =>
    before.asyncWrapper(async () => {
      const found: unknown = await wait();
      await new Promise<void>((resolve) => nextTurn(resolve));
      return found;
    }) as Promise<unknown>,
});

/** What this browser keeps of unsent words, new for each test. jsdom has no IndexedDB. */
export let kept = memoryDrafts();

export const me = {
  user_key: "a",
  display_name: "Test Admin",
  role: "admin",
  passkey_count: 2,
  needs_recovery_code: false,
};

/** How the backups are, unless a test says otherwise. */
export const backups = {
  state: "ok",
  last_success: "2026-03-01T09:00:00Z",
  message: null,
  needs_attention: false,
};

/** A book with nothing in it yet. */
export const emptyOutline = {
  ...{ front: [], body: [], back: [], loose: [], aside: [], trash: [] },
  can_undo: null,
  totals: { words: 0, chapters: 0, come_back: 0 },
  put_back_in: null,
};

/** An object is sent as JSON; null means nothing, and { error, status } a refusal. */
type Answer = object | null;
type Handler = object | null | ((body: unknown) => Answer | Promise<Answer>);

/** Answers these routes, such as "GET /me", and lists the calls it got. */
export function fakeServer(given: Record<string, Handler>) {
  const routes: Record<string, Handler> = {
    "GET /backups/status": backups,
    "GET /outline": emptyOutline,
    "GET /source-files": { files: [] },
    ...given,
  };
  const calls: string[] = [];
  const bodies: Record<string, unknown> = {};
  /** The user_key of whoever is signed in, for a test in which that changes. */
  const session: { is: string | null } = { is: null };
  /** For whom each was asked, or null if that was not said. */
  const names: Record<string, string | null> = {};
  const answerTo = async (url: string, asked?: RequestInit) => {
    const route = `${asked?.method ?? "GET"} ${url.replace(/^\/api/, "")}`;
    calls.push(route);
    names[route] = new Headers(asked?.headers).get("X-User-Key");
    const body: unknown = typeof asked?.body === "string" ? JSON.parse(asked.body) : undefined;
    bodies[route] = body;
    const handler = routes[route];
    // As the real one does it: whose session it is now, against whose page asks.
    if (session.is !== null && names[route] !== null && names[route] !== session.is)
      return new Response('{"error":"other_person"}', { status: 401 });
    if (handler === undefined) throw new Error(`no answer for ${route}`);
    const answer =
      typeof handler === "function"
        ? await (handler as (body: unknown) => Answer | Promise<Answer>)(body)
        : handler;
    if (answer === null) return new Response(null, { status: 204 });
    // A piece has a status too, in words.
    const { status } = answer as { status?: unknown };
    const init = { status: typeof status === "number" ? status : 200 };
    return new Response(JSON.stringify(answer), init);
  };
  vi.stubGlobal("fetch", vi.fn(answerTo));
  return {
    calls,
    bodies,
    names,
    session,
    routes,
    count: (route: string) => calls.filter((c) => c === route).length,
  };
}

/** Waits until this recovery code is on the screen. */
export function findCode(code: string): Promise<void> {
  return waitFor(() => {
    const shown = document.querySelector(".code")?.textContent;
    if (shown !== code) throw new Error(`the code shown is ${shown}`);
  });
}

/** What a copy or cut puts on the clipboard. A cut also takes out what is selected. */
export function toClipboard(dom: HTMLElement, how: "copy" | "cut"): string {
  let html = "";
  const clipboardData = {
    clearData: () => undefined,
    setData: (type: string, data: string) => {
      if (type === "text/html") html = data;
    },
  };
  const event = new Event(how, { bubbles: true, cancelable: true });
  dom.dispatchEvent(Object.assign(event, { clipboardData }));
  return html;
}

let dark = false;
let finger = false;
let rem = 80; // how wide the window is
const listeners = new Set<() => void>();

/** Pretends the device is set to dark, and tells the page when that changes. */
export function setDeviceDark(on: boolean): void {
  dark = on;
  for (const listener of listeners) listener();
}

/** Pretends that the device is used with a finger and not with a mouse. */
export function setDeviceFinger(on: boolean): void {
  finger = on;
}

/** Pretends that the window is so many rem wide. A phone has 24, a tablet 51. */
export function setWidth(wide: number): void {
  rem = wide;
  for (const listener of listeners) listener();
}

function matches(query: string): boolean {
  const least = /width >= ([\d.]+)rem/.exec(query)?.[1];
  if (least !== undefined) return rem >= Number(least);
  if (query.includes("coarse")) return finger;
  return query.includes("pointer") ? !finger : dark;
}

beforeEach(() => {
  dark = false;
  finger = false;
  rem = 80;
  localStorage.clear();
  kept = memoryDrafts();
  onlyHere.clear();
  typedAhead.of(null);
  for (const one of typedAhead.calledOff()) typedAhead.close(one);
  for (const one of restores.all()) restores.close(one);
  browser.drafts = () => kept;
  history.replaceState(null, "", "/");
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return matches(query);
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  // Nothing has a size here.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("PublicKeyCredential", function () {}); // so that passkeys seem to work
  // The editor makes one to paste, and only asks whether it was stopped.
  vi.stubGlobal("ClipboardEvent", class extends Event {});
  // jsdom has <dialog> but not these, and nothing to scroll.
  Element.prototype.scrollIntoView = () => undefined;
  window.scrollTo = () => undefined;
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
});

afterEach(() => {
  cleanup();
  listeners.clear();
  vi.unstubAllGlobals();
});
