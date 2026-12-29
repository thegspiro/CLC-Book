import type { FieldName, Kind } from "./types.ts";

const ONLINE = ["URL", "accessed"] as const;
const KEPT = ["archive_location", "archive_collection", "archive", "archive-place"] as const;

const these = (...fields: FieldName[]): FieldName[] => fields;

/**
 * The fields that a source of each kind prints. Any other field stays with the source and is not
 * printed, so that what is left from another kind does not turn up in the book.
 *
 * First those of the form (web/src/sources/kinds.ts), then, on a line of their own, those that the
 * form does not ask for and that are worth printing when they are there.
 */
export const FIELDS_OF: Record<Kind, readonly FieldName[]> = {
  book: [
    ...these("author", "title", "edition", "publisher", "issued"),
    ...these("editor", "translator", "volume", "number-of-volumes", "collection-title"),
    ...these("publisher-place", "DOI", ...ONLINE, "ISBN"),
    ...these("genre", "medium"),
  ],
  chapter: [
    ...these("author", "title", "container-title", "editor", "publisher", "issued"),
    ...these("translator", "edition", "volume", "collection-title", "page"),
    ...these("publisher-place", "DOI", ...ONLINE, "ISBN"),
    ...these("genre", "medium", "number-of-volumes"),
  ],
  journal: [
    ...these("author", "title", "container-title", "volume", "issue", "issued", "page"),
    ...these("DOI", ...ONLINE, "translator"),
    ...these("editor", "genre", "medium"),
  ],
  magazine: [
    ...these("author", "title", "container-title", "issued"),
    ...these("volume", "issue", "page", ...ONLINE, ...KEPT),
    ...these("editor", "translator", "genre", "medium", "DOI"),
  ],
  newspaper: [
    ...these("author", "title", "container-title", "issued"),
    ...these("publisher-place", "edition", "page", ...ONLINE, ...KEPT),
    ...these("editor", "translator", "genre", "medium", "DOI"),
  ],
  letter: [
    ...these("author", "recipient", "issued", ...KEPT),
    ...these("title", "genre", ...ONLINE),
    ...these("translator", "medium", "container-title", "editor", "publisher", "publisher-place"),
  ],
  sermon: [
    ...these("author", "title", "genre", "event-title", "event-place", "issued"),
    ...these("medium", "publisher", ...ONLINE, ...KEPT),
    ...these(
      "editor",
      "translator",
      "container-title",
      "collection-title",
      "publisher-place",
      "DOI",
    ),
  ],
  interview: [
    ...these("author", "interviewer", "title", "issued"),
    ...these("medium", "container-title", ...ONLINE, ...KEPT),
    ...these("genre", "editor", "translator", "publisher", "DOI"),
  ],
  church_record: [
    ...these("author", "title", "issued", ...KEPT),
    ...these("genre", "number", "page", "publisher", ...ONLINE),
    ...these("editor", "translator", "container-title", "collection-title", "volume", "medium"),
    ...these("publisher-place"),
  ],
  archive: [
    ...these("author", "title", "genre", "issued", ...KEPT),
    ...these("number", ...ONLINE),
    ...these("editor", "translator", "recipient", "collection-title", "volume", "medium", "DOI"),
  ],
  website: [
    ...these("author", "title", "container-title", "publisher", "issued", "accessed", "URL"),
    ...these("editor", "genre"),
    ...these("translator", "medium", "DOI"),
  ],
  other: [
    ...these("author", "title", "genre", "publisher", "issued"),
    ...these(
      "editor",
      "container-title",
      "number",
      "medium",
      "publisher-place",
      ...ONLINE,
      ...KEPT,
    ),
    ...these("translator", "edition", "volume", "number-of-volumes", "collection-title"),
    ...these("event-title", "event-place", "DOI"),
  ],
};
