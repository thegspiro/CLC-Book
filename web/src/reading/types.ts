/** What the server answers readers with: a cleaned copy of a part, and the list of the others. */

export type Audience = "public" | "guests";

export interface SharedPart {
  slug: string;
  title: string;
  audience: Audience;
}

export interface Shelf {
  title: string;
  author: string;
  /** What this reader may open, in the order of the book. */
  parts: SharedPart[];
  is_guest: boolean;
  /** Whether a guest password would open anything. */
  asks: boolean;
}

export interface Release {
  title: string;
  blocks: Block[];
  published_at: string;
  audience: Audience;
}

export interface Look {
  b?: boolean;
  i?: boolean;
  /** Small capitals. */
  sc?: boolean;
  sup?: boolean;
  sub?: boolean;
}

export type Run = ({ t: "text"; s: string } & Look) | { t: "br" } | { t: "note"; runs: Run[] };

export type Block =
  | { t: "p"; runs: Run[] }
  | { t: "h"; level: 1 | 2; runs: Run[] }
  | { t: "quote"; blocks: Block[] }
  | { t: "list"; ordered: boolean; items: Block[][] }
  | { t: "break" };
