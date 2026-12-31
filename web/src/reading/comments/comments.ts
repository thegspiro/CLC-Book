/** What a guest wrote about a part on this device, and what the author answered. */

import { api } from "../../api";
import type { About } from "./places";

export interface Reply {
  id: string;
  said: string;
  written_at: string;
}

export interface OwnComment {
  /** The key that it was sent with. */
  id: string;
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
  /** Whoever is signed in reads the part too, but only guests comment. */
  can_write: boolean;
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
  return own.can_write ? own : null;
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
