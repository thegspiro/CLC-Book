/** The kinds of sources, and which fields each has, in the order of a citation. */

import { FIELDS_OF } from "./formatter";
import {
  dateFields,
  nameFields,
  type DateField,
  type FieldName,
  type Fields,
  type Kind,
  type NameField,
} from "./types";

export interface FieldLook {
  field: FieldName;
  label: string;
  hint?: string;
  /** Takes half of the width, beside another one. */
  short?: true;
}

export interface KindLook {
  label: string;
  hint: string;
  fields: FieldLook[];
  /** Those that few sources of this kind need. */
  more: FieldLook[];
}

/** What a field is called where no kind gives it a better name. */
export const fieldLabels: Record<FieldName, string> = {
  title: "Title",
  "container-title": "Part of",
  "collection-title": "Series",
  publisher: "Publisher",
  "publisher-place": "Place of publication",
  edition: "Edition",
  volume: "Volume",
  issue: "Issue number",
  page: "Pages",
  number: "Number",
  "number-of-volumes": "How many volumes",
  genre: "What it is",
  medium: "Form",
  "event-title": "Occasion",
  "event-place": "Where it was given",
  archive: "Where it is kept",
  archive_collection: "Collection",
  archive_location: "Box and folder",
  "archive-place": "City where it is kept",
  DOI: "DOI",
  ISBN: "ISBN",
  URL: "Web address",
  author: "Author",
  editor: "Editor",
  translator: "Translator",
  recipient: "Written to",
  interviewer: "Interviewer",
  issued: "Date",
  accessed: "Date you looked at it",
};

export const isNameField = (field: FieldName): field is NameField =>
  (nameFields as readonly string[]).includes(field);
export const isDateField = (field: FieldName): field is DateField =>
  (dateFields as readonly string[]).includes(field);

type Extra = Omit<FieldLook, "field" | "label">;
const look = (field: FieldName, label = fieldLabels[field], extra: Extra = {}): FieldLook => ({
  ...{ field, label },
  ...extra,
});
const short = (field: FieldName, label?: string, hint?: string): FieldLook =>
  look(field, label, hint === undefined ? { short: true } : { short: true, hint });

const day = { hint: "Such as June 14, 1987, or only June 1987 or 1987" };
const year = { hint: "Such as 1987", short: true } as const;
const online = [
  look("URL", undefined, { hint: "If it can be read online" }),
  look("accessed", undefined, { hint: "Only needed if the page has no date of its own" }),
];
const doi = look("DOI", undefined, {
  hint: "A number that some articles and books have, such as 10.1000/182",
});
const isbn = look("ISBN", undefined, { hint: "For your own use. It is not printed" });
const place = look("publisher-place", undefined, { hint: "The 17th edition prints it for books" });
const ownPage = look("page", "Page", {
  hint: "For your own use. Each footnote gives the page it means",
});
/** From the smallest to the largest, as Chicago has it. */
const kept = [
  look("archive_location", undefined, { hint: "Such as Box 4, Folder 12" }),
  look("archive_collection", undefined, { hint: "The name of the papers it belongs to" }),
  look("archive", undefined, { hint: "The archive, library, church, or person that has it" }),
  look("archive-place"),
];

export const kinds: Record<Kind, KindLook> = {
  book: {
    label: "Book",
    hint: "A whole book, printed or online",
    fields: [
      look("author"),
      look("title", "Title of the book"),
      look("edition", undefined, { hint: "Only if it is not the first, such as 2nd or revised" }),
      look("publisher"),
      look("issued", "Year", year),
    ],
    more: [
      look("editor"),
      look("translator"),
      ...[short("volume", "Volume you use"), short("number-of-volumes")],
      look("collection-title"),
      ...[place, doi, ...online, isbn],
    ],
  },
  chapter: {
    label: "Chapter in a book",
    hint: "One part of a book, with a title or an author of its own",
    fields: [
      look("author", "Author of the chapter"),
      look("title", "Title of the chapter"),
      look("container-title", "Title of the book"),
      look("editor", "Editor of the book"),
      look("publisher"),
      look("issued", "Year", year),
    ],
    more: [
      look("translator"),
      ...[short("edition"), short("volume")],
      look("collection-title"),
      look("page", "Pages of the chapter", {
        hint: "Such as 45–60. Only the 17th edition prints them",
      }),
      ...[place, doi, ...online, isbn],
    ],
  },
  journal: {
    label: "Journal article",
    hint: "An article in a scholarly journal",
    fields: [
      look("author"),
      look("title", "Title of the article"),
      look("container-title", "Name of the journal"),
      ...[short("volume"), short("issue")],
      ...[look("issued", "Date", { ...year, hint: "Such as Spring 1987" })],
      ...[short("page", "Pages of the article", "Such as 45–60")],
    ],
    more: [doi, ...online, look("translator")],
  },
  magazine: {
    label: "Magazine or newsletter",
    hint: "An article or a whole issue, also of a church newsletter",
    fields: [
      look("author"),
      look("title", "Title of the article", { hint: "Leave this empty for a whole issue" }),
      look("container-title", "Name of the magazine or newsletter"),
      look("issued", "Date of the issue", day),
    ],
    more: [
      ...[short("volume", undefined, "Not printed"), short("issue", undefined, "Not printed")],
      ownPage,
      ...online,
      ...kept,
    ],
  },
  newspaper: {
    label: "Newspaper article",
    hint: "An article, or something else that a newspaper printed",
    fields: [
      look("author"),
      look("title", "Headline"),
      look("container-title", "Name of the newspaper"),
      look("issued", "Date of the paper", day),
    ],
    more: [
      look("publisher-place", "City of the newspaper"),
      ...[short("edition", undefined, "Such as late or city")],
      ownPage,
      ...online,
      ...kept,
    ],
  },
  letter: {
    label: "Letter",
    hint: "A letter, a card, or an email",
    fields: [
      look("author", "Written by"),
      look("recipient"),
      look("issued", "Date of the letter", day),
      ...kept,
    ],
    more: [
      look("title", "Title or subject", { hint: "Only if it has one" }),
      look("genre", undefined, { hint: "“Letter” unless you say otherwise, such as email" }),
      ...online,
    ],
  },
  sermon: {
    label: "Sermon or talk",
    hint: "Something that was said, whether it was written down or recorded or not",
    fields: [
      look("author", "Given by"),
      look("title", "Title of the sermon or talk"),
      look("genre", undefined, { hint: "“Sermon” unless you say otherwise, such as lecture" }),
      look("event-title", undefined, { hint: "Such as Harvest Conference" }),
      look("event-place"),
      look("issued", "Date it was given", day),
    ],
    more: [
      look("medium", undefined, { hint: "Such as cassette or video recording" }),
      look("publisher", "Published by"),
      ...online,
      ...kept,
    ],
  },
  interview: {
    label: "Interview",
    hint: "A conversation you or someone else had for the record",
    fields: [
      look("author", "Who was interviewed"),
      look("interviewer", "Interviewed by"),
      look("title", "Title", { hint: "Only if it has one" }),
      look("issued", "Date of the interview", day),
    ],
    more: [
      look("medium", undefined, { hint: "Such as cassette, video recording, or transcript" }),
      look("container-title", "Printed or shown in"),
      ...online,
      ...kept,
    ],
  },
  church_record: {
    label: "Church record",
    hint: "Minutes, registers, bulletins, reports, and programs",
    fields: [
      look("author", "Church or group that made it"),
      look("title", "Title or description", { hint: "Such as Minutes of the board" }),
      look("issued", "Date", day),
      ...kept,
    ],
    more: [
      look("genre", undefined, { hint: "Such as bulletin or membership register" }),
      ...[short("number"), short("page")],
      look("publisher"),
      ...online,
    ],
  },
  archive: {
    label: "Paper in an archive",
    hint: "A diary, a manuscript, or another paper that was never printed",
    fields: [
      look("author"),
      look("title", "Title or description", { hint: "Such as Diary of the first winter" }),
      look("genre", undefined, { hint: "Such as diary or typescript" }),
      look("issued", "Date", day),
      ...kept,
    ],
    more: [look("number"), ...online],
  },
  website: {
    label: "Website",
    hint: "A page that is only online",
    fields: [
      look("author"),
      look("title", "Title of the page"),
      look("container-title", "Name of the website"),
      look("publisher", "Who runs it", { hint: "Only if the name of the website does not say so" }),
      look("issued", "Date on the page", day),
      look("accessed", undefined, day),
      look("URL"),
    ],
    more: [look("editor"), look("genre", undefined, { hint: "Such as blog or video" })],
  },
  other: {
    label: "Something else",
    hint: "Whatever none of the others fits, such as a pamphlet, a map, or a film",
    fields: [
      look("author", "Who made it"),
      look("title", "Title or description"),
      look("genre", undefined, { hint: "Such as pamphlet, map, or film" }),
      look("publisher"),
      look("issued", "Date", day),
    ],
    more: [
      look("editor"),
      look("container-title"),
      look("number"),
      look("medium"),
      look("publisher-place"),
      ...online,
      ...kept,
    ],
  },
};

const inForm = ({ fields, more }: KindLook) =>
  new Set([...fields, ...more].map(({ field }) => field));

/**
 * What a source of this kind prints and the form does not ask for, as few have it. It has to be
 * in the form when it is there, or nobody could see where it comes from.
 */
export function rarer(kind: Kind, isThere: (field: FieldName) => boolean): FieldLook[] {
  const asked = inForm(kinds[kind]);
  return FIELDS_OF[kind]
    .filter((field) => !asked.has(field) && isThere(field))
    .map((field) => look(field));
}

/** What is filled in and is not printed for a source of this kind. */
export function alsoKept(kind: Kind, fields: Fields): FieldName[] {
  const used = new Set(FIELDS_OF[kind]);
  return (Object.keys(fieldLabels) as FieldName[]).filter(
    (field) => fields[field] !== undefined && !used.has(field),
  );
}

export const labelIn = (kind: Kind, field: FieldName): string =>
  [...kinds[kind].fields, ...kinds[kind].more].find((one) => one.field === field)?.label ??
  fieldLabels[field];
