// Formats a whole book for the server, which has no other way to run this. Reads
// {"edition", "sources", "chapters"} from stdin, where a chapter is a list of its footnotes, and
// writes {"chapters", "bibliography"}.
import { text } from "node:stream/consumers";
import { loadFormatter } from "./index.ts";
import type { Edition, Footnote, Source } from "./types.ts";

interface Book {
  edition: Edition;
  sources: Source[];
  chapters: Footnote[][];
}

try {
  const book = JSON.parse(await text(process.stdin)) as Book;
  if (!["17", "18"].includes(book.edition)) throw new RangeError("edition");
  const formatter = await loadFormatter(book.edition);
  const cited = book.chapters
    .flat()
    .flatMap((note) => note.parts)
    .flatMap((part) => (part.type === "source" ? [part.source_id] : []));
  const result = {
    chapters: book.chapters.map((notes) => formatter.chapter(notes, book.sources)),
    bibliography: formatter.bibliography(cited, book.sources),
  };
  process.stdout.write(JSON.stringify(result));
} catch (error) {
  // Only the kind of error: its message can carry what is in a source, and this goes to a log.
  process.stderr.write(`The formatter failed: ${error instanceof Error ? error.name : "Error"}\n`);
  process.exitCode = 1;
}
