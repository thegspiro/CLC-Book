/** What was found, in plain words. */

import { importMessage } from "../messages";
import { counted } from "../writing/words";
import type { Found, Group, Piece } from "./types";

export const groups: Record<Group, { name: string; about: string }> = {
  matched: {
    name: "Matched",
    about:
      "The source is clear. The book prints it in Chicago style, so small things can look different, such as the place of publication.",
  },
  probable: {
    name: "Probably matched",
    about: "Something was not certain, such as a name spelled in another way. Look at these.",
  },
  unmatched: {
    name: "Not matched",
    about: "No source was found for these. Choose one, or keep your words.",
  },
  own_words: {
    name: "In your own words",
    about: "These name no source, so they print as you typed them.",
  },
};

export const placeOfPiece: Record<Piece["place"], string> = {
  front: "Before the chapters",
  body: "Chapter",
  back: "After the chapters",
};

const sum = (found: Found, of: Piece["place"][]) =>
  found.pieces.filter(({ place }) => of.includes(place)).length;

/** "12 chapters and 3 pages" */
export function piecesIn(found: Found): string {
  const [chapters, pages] = [sum(found, ["body"]), sum(found, ["front", "back"])];
  const said = [
    ...(chapters > 0 ? [counted(chapters, "chapter")] : []),
    ...(pages > 0 ? [counted(pages, "page")] : []),
  ];
  return said.length === 0 ? "no chapters" : said.join(" and ");
}

/** Tells of the changes that were tracked in Word. Null if there are none. */
export function suggestionsIn({ pieces }: Found): string | null {
  const many = pieces.reduce((all, { counts }) => all + counts.suggestions, 0);
  if (many === 0) return null;
  const [comes, each] = many === 1 ? ["comes", "it"] : ["come", "each one"];
  return `${counted(many, "suggested change")} ${comes} along. You accept or reject ${each} in the Editing view.`;
}

/** One sentence for each kind of doubt in server/clcbook/word/reader.py, and in transfer/view.py. */
const doubts: Record<string, string> = {
  no_headings:
    "No headings were found, so all of it is one chapter. If it has chapters, give their titles the style Heading 1 in Word, and send it again.",
  untitled: "These chapters or pages have no title. You can give them one under Chapters.",
  long_title:
    "These titles are very long, so each was cut. All of it is the first paragraph of its chapter.",
  note_in_title: "A footnote stood on a title. It is now at the first words of that chapter.",
  topics: "Headings in these styles became small headings inside a section.",
  list_restarts: "A numbered list was broken off and went on here. Now it begins at 1 again.",
  link_broken: "These words lead to a place that is not in the file.",
  page_typed:
    "These page numbers of your own book were typed by hand. They may be wrong when it prints.",
  no_caption: "These pictures have no caption.",
  shared_caption: "Several pictures share this caption.",
  caption_alone: "This looks like a caption, but there is no picture beside it.",
  credit_alone: "This credit is for a picture that was not found in the file.",
  picture_missing: "A picture is missing from the file. It stood near these words.",
  table: "Here was a table. Its words are now plain paragraphs.",
  text_box: "Here was a box with text. Its words are now plain paragraphs.",
  drawing: "A drawing or chart could not be brought along. These are the words in it.",
  equation: "An equation became plain letters and signs.",
  symbol: "A special sign became a plain one. See whether it is the right one.",
  underline: "These words were underlined. That was not kept.",
  strike: "These words were struck through. They are in the text, without the line.",
  small_caps: "These words were in small capitals. That was not kept.",
  highlight: "These words were highlighted. That was not kept.",
  raised: "These words were set higher than the others. That was not kept.",
  lowered: "These words were set lower than the others. That was not kept.",
  deleted:
    "You had deleted these words, with changes tracked in Word. They were not brought along.",
  added:
    "These were added with changes tracked in Word, and are in the text already: whole paragraphs or lines, footnotes, pictures, or marks for the index. Take out what you do not want.",
  change_beside:
    "Here something was changed, with changes tracked in Word, where no suggestion can stand, such as in a title or a caption. Your words from before are kept. These are the words after the change.",
  deleted_kept:
    "These were deleted with changes tracked in Word, but are still there. If you agree, take them out yourself.",
  paragraphs:
    "Here a paragraph or a line was joined to another or divided, with changes tracked in Word. It is still as it is in the file.",
  hidden: "These words were hidden in Word. They were not brought along.",
  comment: "Comments from Word are not in the text. These are their words.",
  note_missing: "A footnote has no words in the file.",
  note_repeated: "A footnote was pointed to twice. It is only at the first of the two places.",
  note_unused: "Nothing in the text points to these footnotes, so they are not in it.",
  sign: "A ## stood in a caption or in the bibliography, where there can be no mark.",
  unreadable: "Another file was put inside this one, and could not be read.",
  note_in_caption:
    "A footnote stood in the caption of a picture. It is kept with the picture, and is not in the text.",
  change_in_note:
    "Changes are suggested in these footnotes. They come along with a footnote that keeps your words. If you confirm it as a source, or did so for an earlier file, they do not, as the book then writes it from the source. These are the words after the changes.",
  long_note:
    "This footnote is longer than a footnote can be, so the book cannot be brought in with it. Shorten it in Word and send the file again.",
};
export const doubtWords = (kind: string) =>
  doubts[kind] ?? "Something here may not have come along as it was. Look at these words.";
/** For the tests. */
export const doubtKinds = Object.keys(doubts);

const leftOut: Record<string, string> = {
  contents: "The table of contents. The book makes its own.",
  index: "The index. The book will make its own.",
  credits: "The list of picture credits. Each credit went to its picture.",
  bibliography: "The bibliography. Its entries are under Sources, and the book prints its own.",
  headers: "The words at the top and the bottom of the pages. The book sets its own.",
};
export const leftOutWords = (kind: string) => leftOut[kind] ?? "This was left out.";

/** That some of the answers were refused, and which. */
export function refusedWords(about: readonly string[]): string {
  if (about.length === 1) return `${importMessage("bad_answer")} It was about ${about.join("")}.`;
  const [named, more] = [about.slice(0, 3), about.length - 3];
  const all = more > 0 ? [...named, counted(more, "other")] : named;
  return `The server could not accept ${about.length} of your answers, so these are not kept. The others are. Look at them again, and choose anew. They were about ${all.slice(0, -1).join(", ")} and ${all.at(-1) ?? ""}.`;
}

export const places = (n: number) => counted(n, "place");
export const footnotes = (n: number) => counted(n, "footnote");
