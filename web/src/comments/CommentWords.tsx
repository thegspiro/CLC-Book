import type { GuestComment } from "./types";
import { around } from "./words";

/** The words that a comment is about, with a little of what stood around them. */
export function CommentWords({ comment }: { comment: GuestComment }) {
  const { before, after } = around(comment);
  return (
    <>
      {before}
      <mark>{comment.words}</mark>
      {after}
    </>
  );
}
