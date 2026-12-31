/** What the Sharing screen says, in words. */

import { excerptOf, listed } from "../exports/words";
import { isUnanswered, sharingMessage } from "../messages";
import type { Audience } from "../reading/types";
import { addressOf } from "../writing/tree";
import { count, counted } from "../writing/words";
import { previewPath, type Around } from "./parts";
import type { Asked } from "./SharingProvider";
import type { GuestPassword, Problem, Shared, Warning } from "./types";

export type Setting = "private" | Audience;

export const settings: Record<Setting, { name: string; about: string }> = {
  private: { name: "Private", about: "Only people with an account" },
  guests: { name: "Guests", about: "Anyone with a guest password" },
  public: {
    name: "Public",
    about:
      "Anyone, without a password. It is listed on the book’s reading page. Search engines are asked not to list it.",
  },
};
/** As in "Publish for guests". */
export const readers: Record<Audience, string> = { guests: "guests", public: "anyone" };

export const day = (time: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long" }).format(new Date(time));

/** The whole address of a page for readers. Without a slug it is their front page. */
export const addressFor = (slug?: string) =>
  `${window.location.origin}/read${slug === undefined ? "" : `/${encodeURIComponent(slug)}`}`;

// --- what is shared

/** What readers do not have yet, or null if they have all of it. */
export function sinceThen({ names_changed, text_changed }: Shared): string | null {
  if (names_changed)
    return "A published name in it has changed since, or is new. Readers still see what was there before. Publish it again.";
  if (text_changed)
    return "You have changed the text since, or the title of the book. Readers get that only when you publish it again.";
  return null;
}

const places = { chapter: "the chapter", section: "the section it belongs to" };
const open = { public: "public", guests: "for guests" };

/** Who can read a section although it is private, or for guests only. */
export function inAround({ audience, by, isSure }: Around): string {
  const who = audience === "public" ? "Anyone" : "Guests";
  const where = `${places[by]}, which is ${open[audience]}`;
  return isSure
    ? `${who} can read it in ${where}.`
    : `${who} may be able to read it in ${where}, and has changed since it was published.`;
}

/** Of the sections without a page of their own, of which the chapter can be published. */
export function foldWords(n: number, around: Around | null): string {
  if (around === null) return counted(n, "private section");
  const are = around.isSure ? (n === 1 ? "is" : "are") : "may be";
  return `${counted(n, "section")} that ${are} open with the chapter`;
}

/** What taking it down has done, and what it has not. */
export function downWords(name: string, isGone: boolean, around: Around | null): string {
  if (isGone) return `“${name}” is off the list.`;
  if (around === null)
    return `“${name}” is private now. Its link no longer opens it. If you publish it again, the link is the same.`;
  const who = around.audience === "public" ? "anyone" : "guests";
  const still = around.isSure ? "can still" : "may still be able to";
  const other = around.by === "chapter" ? "the chapter" : "that section";
  return `The link of “${name}” no longer opens it, but ${who} ${still} read it in ${places[around.by]}, which is ${open[around.audience]}. To close it there too, take down ${other}, or take this out of the text and publish ${other} again.`;
}

/** The server may have done it before it failed. */
export const isUnsure = (code: string) => isUnanswered(code) || code === "server_error";
export const whyUnsure = (code: string) =>
  isUnanswered(code) ? "No answer came" : "Something went wrong on the server";

/** Of what was asked for and not done, or not for certain. It can be read on any screen. */
export function failedWords({ work, error }: Asked): string {
  const code = error ?? "server_error";
  const name = `“${work.name}”`;
  if (work.kind === "take down") {
    if (work.one.is_there === "gone")
      return `${name} may still be on the list. ${sharingMessage(code)}`;
    return isUnanswered(code)
      ? `No answer came, so ${name} may still be open to readers. Try again.`
      : `${name} may still be open to readers. ${sharingMessage(code)}`;
  }
  if (work.kind === "cancel")
    return code === "not_found"
      ? `The password ${name} is not there any more.`
      : `The password ${name} may still work. ${sharingMessage(code)}`;
  if (isUnsure(code))
    return `${whyUnsure(code)}, so it is not known whether ${name} was published. The list of what is shared says how it is now.`;
  if (code === "changed_since" || code === "names_left")
    return `${name} was not published, because something in it was changed after the preview was made. Look at it again.`;
  if (code === "not_found")
    return `${name} was not published. It is no longer in the book, or it is in the trash.`;
  return `${name} was not published. ${sharingMessage(code)}`;
}

/** Why it is not in the outline. */
export function whereItIs({ is_there, heading_id }: Shared): string {
  if (is_there === "trash")
    return "It is in the trash, so nobody can open it now. If you put it back, readers can open it again.";
  if (is_there === "gone")
    return heading_id === null
      ? "This chapter was deleted, so nobody can open it any more."
      : "This section is no longer in the book, so nobody can open it any more.";
  return "It is shared, but the outline here does not show it. Reload the page to see where it is.";
}

// --- before it is published

interface AboutProblem {
  says: string;
  excerpt: string;
  /** Where it can be fixed. */
  links: { to: string; words: string }[];
}

/** The server divides them with a semicolon. */
const realNames = (words: string) =>
  words
    .split("; ")
    .map((name) => `“${name}”`)
    .join(" and ");

/** `at` is the piece that is looked at, and its title. */
export function aboutProblem(
  problem: Problem,
  at: { piece_id: number; title: string },
): AboutProblem {
  const { kind, name, words, subject_id, source_id, heading_id, other } = problem;
  const text = {
    to: addressOf({ piece_id: at.piece_id, ...(heading_id === null ? {} : { heading_id }) }),
    words: "Open the text",
  };
  const person =
    subject_id === null ? text : { to: `/people/${subject_id}`, words: `Open ${name}` };
  const excerpt = excerptOf(words, kind);
  switch (kind) {
    case "name_untagged":
      return {
        says: `The real name of ${name} has no tag here, so readers would see it. Tag it in Find mentions, or say there that it is somebody else.`,
        excerpt,
        links: [
          subject_id === null
            ? text
            : { to: `/people/mentions?of=${subject_id}`, words: "Find mentions" },
        ],
      };
    case "name_under_another_tag":
      return {
        says: `The real name of ${name} is in words that are tagged for ${other ?? "something that is no longer in your list"}, so readers would see it. Tag the name alone for ${name}, or write it another way.`,
        excerpt,
        links: [text],
      };
    case "name_out_of_reach": {
      const isInText = heading_id !== null || at.title.includes(words.trim());
      return {
        says: `The real name of ${name} is where no tag can be: in a title, a subheading, an address, or beside a source. Readers would see it, so change it yourself.`,
        excerpt,
        links: isInText
          ? [text]
          : [text, { to: "/export/layout", words: "Open the title of the book" }],
      };
    }
    case "stand_in_missing":
      return {
        says: `This is another name of ${name}, and nothing stands in for it, so readers would see it. Add it to their other names, with a stand-in.`,
        excerpt,
        links: [person],
      };
    case "source_names_person":
      return {
        says: `A source that is cited here seems to name ${name}. Readers would see it as it is, so that they can find the source.`,
        excerpt,
        links: [
          source_id === null ? text : { to: `/sources/${source_id}`, words: "Open the source" },
        ],
      };
    case "relative_unchanged":
      return {
        says: `${name} has the same last name as someone with a published name, and keeps it. Readers could tell who is meant. You can give ${name} a published name too.`,
        excerpt: "", // it is the name of the other one, which says less than it seems to
        links: [person],
      };
    case "name_in_another":
      return {
        says: `“${name}” is in your list and has the real last name of ${realNames(words)} in it. Readers would see it wherever it is named. Write it another way in the text, or tick it if it gives nobody away.`,
        excerpt: "",
        links: [person],
      };
    case "real_name_in_stand_in":
      return {
        says: `The published name of ${name} has the real last name of ${realNames(words)} in it, so readers would see that. You can choose another one.`,
        excerpt: "",
        links: [person],
      };
    case "stand_in_taken":
      return {
        says: `The published name of ${name} is also what someone else in your list is called. Readers could take one for the other. You can choose another one.`,
        excerpt,
        links: [person],
      };
    case "holds_guests_section":
      return {
        says: `“${name}” is a section of this, and it is for guests only. If you publish this for anyone, anyone can read that section too.`,
        excerpt: "",
        links: [
          heading_id === null
            ? text
            : {
                to: previewPath({ piece_id: at.piece_id, heading_id }, "guests"),
                words: "Open that section",
              },
        ],
      };
    default:
      return { says: "Look at this before readers see it.", excerpt, links: [text] };
  }
}

const MANY = 5;

/** Of whoever is named without a tag so often that ticking each would be done without a look, or
 * null if nobody is. */
export function settleWords(problems: readonly Problem[]): Omit<AboutProblem, "excerpt"> | null {
  const places = new Map<number, { name: string; n: number }>();
  for (const { kind, name, subject_id } of problems)
    if (kind === "name_untagged" && subject_id !== null)
      places.set(subject_id, { name, n: (places.get(subject_id)?.n ?? 0) + 1 });
  const people = [...places].filter(([, { n }]) => n >= MANY);
  if (people.length === 0) return null;
  const names = people.map(([, { name }]) => name);
  return {
    says: `${listed(names)} ${names.length === 1 ? "is" : "are"} named without a tag in many places. Settle each in Find mentions. A tag there holds for good, and a no for as long as the words around it stay the same. A tick here is only for this chapter or section.`,
    links: people.map(([id, { name }]) => ({
      to: `/people/mentions?of=${id}`,
      words: `Find mentions of ${name}`,
    })),
  };
}

const warnings: Record<string, (n: number) => string> = {
  come_back: (n) => `${counted(n, "place")} to come back to. Readers do not see your marks.`,
  source_needed: (n) =>
    `${counted(n, "place")} where a source is needed. Readers do not see that it is missing.`,
  suggestions: (n) =>
    `${counted(n, "suggested change")} not decided yet. Readers get the words as they are without ${n === 1 ? "it" : "them"}.`,
  unsure_note: (n) =>
    `${counted(n, "footnote")} you are not sure of. Readers see ${n === 1 ? "it" : "them"} like any other.`,
  source_removed: (n) =>
    n === 1
      ? "1 place cites a source that was removed from your list. Readers still see it."
      : `${count(n)} places cite a source that was removed from your list. Readers still see them.`,
  photos: (n) => `${counted(n, "photo")} in it ${n === 1 ? "is" : "are"} not shown to readers yet.`,
  left_out: (n) =>
    n === 1
      ? "1 thing in it cannot be shown to readers yet, and is left out."
      : `${count(n)} things in it cannot be shown to readers yet, and are left out.`,
};
export const NOTHING_WRITTEN = "nothing_written";
export const warningWords = ({ code, count: n }: Warning) =>
  warnings[code]?.(n) ?? `${counted(n, "place")} to look at.`;

/** Why it cannot be published yet, or null if it can. */
export function whyNot(state: { isMaking: boolean; isEmpty: boolean; left: number }) {
  const { isMaking, isEmpty, left } = state;
  if (isMaking) return "The preview has to be ready first.";
  if (isEmpty) return "Nothing is written here yet, so there is nothing to publish.";
  if (left === 0) return null;
  return left === 1
    ? "1 thing is left to look at. Fix it, or tick “This is fine” beside it."
    : `${count(left)} things are left to look at. Fix each, or tick “This is fine” beside it.`;
}

// --- guest passwords

export function usedWords({ entered, devices, last_used_at }: GuestPassword): string {
  if (entered === 0) return "Not used yet.";
  const times = entered === 1 ? "once" : `${count(entered)} times`;
  const last = last_used_at === null ? "" : ` Last used ${day(last_used_at)}.`;
  return `Entered ${times}, on about ${counted(devices, "device")}.${last}`;
}
