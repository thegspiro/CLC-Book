/**
 * A place that was chosen in a text or a recording, on its way to a chapter. It is kept in this
 * browser and not only in this window, as the chapter may be open in another.
 */

import type { Locator, LocatorType } from "../../../citations/src/types.ts";
import { recall, remember } from "../stored";

export interface Carried {
  source_id: number;
  locator: Locator | null;
  /** What the source is called. */
  title: string;
}

const NAME = "attached.cite";
const types: LocatorType[] = ["page", "time", "chapter", "section", "number", "volume"];
/** Where the browser cannot keep it, it holds until the page is closed. */
let here: { userKey: string; what: Carried | null } | null = null;

export function carry(userKey: string, what: Carried | null): void {
  here = { userKey, what };
  remember(NAME, userKey, what);
}

function isLocator(value: unknown): value is Locator | null {
  if (value === null) return true;
  if (typeof value !== "object" || !("type" in value) || !("value" in value)) return false;
  return types.some((type) => type === value.type) && typeof value.value === "string";
}

export function carried(userKey: string): Carried | null {
  const kept = recall(NAME, userKey);
  if (typeof kept !== "object" || kept === null)
    return here?.userKey === userKey && !canKeep() ? here.what : null;
  if (!("source_id" in kept && "locator" in kept && "title" in kept)) return null;
  const { source_id, locator, title } = kept;
  return typeof source_id === "number" && typeof title === "string" && isLocator(locator)
    ? { source_id, locator, title }
    : null;
}

function canKeep(): boolean {
  try {
    localStorage.setItem("clc.probe", "1");
    localStorage.removeItem("clc.probe");
    return true;
  } catch {
    return false;
  }
}
