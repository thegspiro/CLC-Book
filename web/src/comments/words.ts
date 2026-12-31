/** What is said about the comments of guests, in words. */

import { isUnanswered, messageFor } from "../messages";
import { counted } from "../writing/words";
import type { Work } from "./CommentsProvider";
import type { GuestComment } from "./types";

export const LIST = "/sharing/comments";
export const listOf = (part: number) => `${LIST}?part=${part}`;

export const waits = (n: number) => `${counted(n, "comment")} ${n === 1 ? "waits" : "wait"}`;
export const waitWords = (n: number) => `${waits(n)} for you`;

export const isWaiting = ({ dealt_with_at }: GuestComment) => dealt_with_at === null;
/** How many wait, without those that are only still shown. */
export const countOf = (comments: readonly GuestComment[]) =>
  comments.filter((one) => isWaiting(one) && !one.isDeleted).length;

const AROUND = 40;
const inLine = (words: string) => words.replace(/\s+/g, " ");

/** A little of what stood on each side, from the beginning or to the end of a word. */
export function around({ before, after }: Pick<GuestComment, "before" | "after">) {
  const [head, tail] = [inLine(before), inLine(after)];
  return {
    before: head.length > AROUND ? head.slice(-AROUND).replace(/^\S*\s/, "…") : head,
    after: tail.length > AROUND ? tail.slice(0, AROUND).replace(/\s\S*$/, "…") : tail,
  };
}

const REPLY_LENGTH = 4000;

/** What is wrong with a reply, or null. It is measured as the server does. */
export function faultIn(said: string): string | null {
  if (said.trim() === "") return "Type your reply first.";
  const has = Array.from(said.trim()).length;
  return has > REPLY_LENGTH
    ? `Make it shorter: up to ${counted(REPLY_LENGTH, "character")}. It has ${counted(has, "character")}.`
    : null;
}

const failures: Record<Work, string> = {
  reply: "Your reply was not sent, and is still here.",
  "deal with": "That was not kept.",
  delete: "The comment was not deleted.",
  "delete reply": "Your reply was not deleted.",
};

/** Why something was not done with a comment, or is not known to be. */
export function failedWords(work: Work, code: string): string {
  if (code === "not_found") return "This comment was deleted meanwhile.";
  if (isUnanswered(code))
    return work === "reply"
      ? "No answer came, so it is not known whether your reply was sent. It is still here. Send it again as it is, and it arrives only once."
      : "No answer came, so it is not known whether that was done. Try again.";
  return `${failures[work]} ${messageFor(code)}`;
}

/** Asked before the text of a reply goes that can no longer be sent. */
export const SURE_UNSENT = "Delete the reply that you have not sent?";
