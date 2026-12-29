export type Edition = "18" | "17";

export type Kind =
  | "book"
  | "chapter"
  | "journal"
  | "magazine"
  | "newspaper"
  | "letter"
  | "sermon"
  | "interview"
  | "church_record"
  | "archive"
  | "website"
  | "other";

// The names of the fields are those of CSL, the format that Zotero uses.
export const TEXT_FIELDS = [
  "title",
  "container-title",
  "collection-title",
  "publisher",
  "publisher-place",
  "edition",
  "volume",
  "issue",
  "page",
  "number",
  "number-of-volumes",
  "genre",
  "medium",
  "event-title",
  "event-place",
  "archive",
  "archive_collection",
  "archive_location",
  "archive-place",
  "DOI",
  "ISBN",
  "URL",
] as const;
export const NAME_FIELDS = ["author", "editor", "translator", "recipient", "interviewer"] as const;
export const DATE_FIELDS = ["issued", "accessed"] as const;

export type TextField = (typeof TEXT_FIELDS)[number];
export type NameField = (typeof NAME_FIELDS)[number];
export type DateField = (typeof DATE_FIELDS)[number];
export type FieldName = TextField | NameField | DateField;

/** A person has a family name, a given name, or both. A group has only `literal`. */
export interface Name {
  family?: string;
  given?: string;
  suffix?: string;
  "non-dropping-particle"?: string;
  "dropping-particle"?: string;
  literal?: string;
}

export type CslDate =
  | {
      /** One entry, or two for a range: [year], [year, month], or [year, month, day]. */
      "date-parts": number[][];
      /** 1 is spring. */
      season?: number;
      circa?: boolean;
    }
  | { literal: string };

export type Fields = { [F in TextField]?: string } & { [F in NameField]?: Name[] } & {
  [F in DateField]?: CslDate;
};

/** What has more keys than these may be given too. */
export interface Source {
  id: number;
  kind: Kind;
  fields: Fields;
  /** In the bibliography also when it is not cited, or when Chicago would leave it out. */
  always_listed: boolean;
}

export type LocatorType = "page" | "time" | "chapter" | "section" | "number" | "volume";

export interface Locator {
  type: LocatorType;
  value: string;
}

export interface TextNode {
  type: "text";
  text: string;
  marks?: { type: string }[];
}

export interface WordsPart {
  type: "words";
  content: TextNode[];
}

export interface SourcePart {
  type: "source";
  source_id: number;
  locator: Locator | null;
  prefix: string;
  suffix: string;
}

export type Part = WordsPart | SourcePart;

/** The attributes of a footnote in a text. */
export interface Footnote {
  id: string;
  unsure: boolean;
  parts: Part[];
}

/** Some text and how it looks. */
export interface Run {
  text: string;
  italic?: true;
  bold?: true;
  small_caps?: true;
  superscript?: true;
  subscript?: true;
}

export interface FormattedNote {
  id: string;
  runs: Run[];
  /** The sources it cites that are not in the list. */
  missing: number[];
}

export interface Preview {
  /** The first footnote in a chapter that cites it. */
  full: Run[];
  /** One further on. */
  later: Run[];
  /** In the bibliography. Given also when it is left out. */
  entry: Run[];
  left_out: boolean;
}

export interface Entry {
  id: number;
  runs: Run[];
}

export interface Formatter {
  /** Of this source alone, as if the book had no other. */
  preview(source: Source): Preview;
  /** The footnotes of one chapter, in the order of the text. */
  chapter(notes: Footnote[], sources: Source[]): FormattedNote[];
  /** What was cited and what is always listed, without what Chicago leaves out, in order. */
  bibliography(cited: Iterable<number>, sources: Source[]): Entry[];
}
