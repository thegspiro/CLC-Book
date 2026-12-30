/** What every step gets to work with. */

import type { Decided } from "./answering";
import type { Book } from "./book";
import type { Formatter } from "../sources/formatter";
import type { Source } from "../sources/types";
import type { Answer } from "./types";

export interface Desk {
  importId: number;
  book: Book;
  decided: Decided;
  /** Null as long as they are not read. */
  library: readonly Source[] | null;
  formatter: Formatter | "failed" | null;
  /** Loads what is needed to show how it will print. */
  tryAgain: () => void;
  /**
   * Keeps these answers. With words about many of them, they can be undone from there, and `onUndo`
   * goes back to where they are.
   */
  give: (answers: readonly Answer[], words?: string, onUndo?: () => void) => void;
  /** For what is typed. */
  type: (answer: Answer) => void;
  /** Says it to those who cannot see that something has changed in its place. */
  say: (words: string) => void;
}
