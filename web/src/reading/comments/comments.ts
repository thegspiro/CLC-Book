/** What a guest wrote about a part on this device, and what the author answered. */

import { api, ApiError } from "../../api";
import type { About } from "./places";

export interface Reply {
  id: number;
  said: string;
  written_at: string;
}

export interface OwnComment {
  id: number;
  /** Where its words stand now. Null for one about the whole page, and if they are gone. */
  place: number | null;
  is_gone: boolean;
  words: string;
  name: string;
  said: string;
  written_at: string;
  replies: Reply[];
}

export interface Own {
  /** The name that was given last, or "". */
  name: string;
  comments: OwnComment[];
}

interface Written {
  key: string;
  name: string;
  said: string;
  about: About | null;
}

const NAME_LENGTH = 80;
const SAID_LENGTH = 4000;
const addressOf = (slug: string) => `/read/${encodeURIComponent(slug)}/comments` as const;

/** Null for whoever may read but not comment here. */
export async function ownComments(slug: string, signal: AbortSignal): Promise<Own | null> {
  const own = await api.get<Own>(addressOf(slug), { signal });
  // Only a guest gets either.
  if (own.name !== "" || own.comments.length > 0) return own;
  return (await mayWrite(slug)) ? own : null;
}

/**
 * Whoever is signed in is answered as a guest who has not written yet, and only sending tells the
 * two apart. A comment without a name is never kept: a guest is told so, and others that they may
 * not write.
 */
async function mayWrite(slug: string): Promise<boolean> {
  try {
    await sendComment(slug, { key: crypto.randomUUID(), name: "", said: "", about: null });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.code === "guests_only") return false;
    // Slowed down, which whoever opens many pages can be: sending says it if it is not so.
    if (error.code === "name_missing" || error.status === 429) return true;
    throw error;
  }
  return true;
}

export function sendComment(slug: string, written: Written): Promise<OwnComment> {
  const { key, name, said, about } = written;
  const { words, before, after, place } = about ?? {
    words: "",
    before: "",
    after: "",
    place: null,
  };
  return api.post<OwnComment>(addressOf(slug), { key, name, said, words, before, after, place });
}

// What the server takes in no name and no comment, and what a guest cannot see in what was pasted.
const unseen = /[\p{Cc}\p{Cs}]/gu;

export const tidyName = (typed: string) => typed.replace(unseen, " ").trim();
export const tidySaid = (typed: string) =>
  typed
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .split("\n")
    .map((line) => line.replace(unseen, ""))
    .join("\n")
    .trim();

/** What is wrong with each of the two, if anything. */
export function faultsIn(name: string, said: string): { name: string | null; said: string | null } {
  const [nameHas, saidHas] = [name, said].map((one) => Array.from(one).length) as [number, number];
  const number = new Intl.NumberFormat("en-US");
  return {
    name:
      name === ""
        ? "Type your name first."
        : nameHas > NAME_LENGTH
          ? `Make it shorter: up to ${NAME_LENGTH} characters.`
          : null,
    said:
      said === ""
        ? "Type your comment first."
        : saidHas > SAID_LENGTH
          ? `Make it shorter: up to ${number.format(SAID_LENGTH)} characters. It has ${number.format(saidHas)}.`
          : null,
  };
}
