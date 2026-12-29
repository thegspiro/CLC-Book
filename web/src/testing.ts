/** Helpers for the unit tests: a stand-in server, device, and dialog. */

import { cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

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
    ...given,
  };
  const calls: string[] = [];
  const bodies: Record<string, unknown> = {};
  const answerTo = async (url: string, init?: RequestInit) => {
    const route = `${init?.method ?? "GET"} ${url.replace(/^\/api/, "")}`;
    calls.push(route);
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    bodies[route] = body;
    const handler = routes[route];
    if (handler === undefined) throw new Error(`no answer for ${route}`);
    const answer =
      typeof handler === "function"
        ? await (handler as (body: unknown) => Answer | Promise<Answer>)(body)
        : handler;
    if (answer === null) return new Response(null, { status: 204 });
    const { status = 200 } = answer as { status?: number };
    return new Response(JSON.stringify(answer), { status });
  };
  vi.stubGlobal("fetch", vi.fn(answerTo));
  return {
    calls,
    bodies,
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

let dark = false;
let finger = false;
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

beforeEach(() => {
  dark = false;
  finger = false;
  localStorage.clear();
  history.replaceState(null, "", "/");
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return query.includes("pointer") ? !finger : dark;
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  vi.stubGlobal("PublicKeyCredential", function () {}); // so that passkeys seem to work
  // jsdom has <dialog> but not these, and nothing to scroll.
  Element.prototype.scrollIntoView = () => undefined;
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
