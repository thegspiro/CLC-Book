import type { OwnComment } from "./comments";

const day = (time: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long" }).format(new Date(time));

/** One comment, what it is about, and what the author replied. */
export function CommentText({ comment }: { comment: OwnComment }) {
  const { words, is_gone, said, name, written_at, replies } = comment;
  return (
    <div className="comment-text">
      {words === "" ? (
        <p className="quiet">About the whole page</p>
      ) : (
        <blockquote>{words}</blockquote>
      )}
      {is_gone && <p className="quiet">These words are no longer in the text.</p>}
      <p className="comment-said">{said}</p>
      <p className="quiet">
        {name}, {day(written_at)}
      </p>
      {replies.map((reply) => (
        <div key={reply.id} className="comment-reply">
          <h3>The author replied</h3>
          <p className="comment-said">{reply.said}</p>
          <p className="quiet">{day(reply.written_at)}</p>
        </div>
      ))}
    </div>
  );
}
