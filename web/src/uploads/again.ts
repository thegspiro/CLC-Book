/** Trying the step after a file has arrived again: something is made of it, on the server. */

import { ApiError } from "../api";

/** With each try that fails, it waits longer. */
export const WAITS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];

/** What passes by itself. A fault of the server may be there for this file only. */
export const passes = (cause: unknown, tries: number) =>
  cause instanceof ApiError &&
  (cause.status === 0 ||
    cause.status === 429 ||
    cause.status > 500 ||
    (cause.status === 500 && tries < WAITS_MS.length)) &&
  cause.code !== "no_room";

/** As long as belongs to so many tries, or until the connection is back. */
export const pause = (tries: number) =>
  new Promise<void>((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      window.removeEventListener("online", wake);
      resolve();
    };
    const timer = setTimeout(wake, WAITS_MS[Math.min(tries, WAITS_MS.length - 1)]);
    window.addEventListener("online", wake);
  });
