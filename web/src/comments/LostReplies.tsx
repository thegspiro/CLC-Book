import { useId, useLayoutEffect, useRef, useState } from "react";
import { Copy } from "../sharing/Copy";
import { Button } from "../ui/Button";
import { cardId, useNextCard } from "./CommentCard";
import { useComments, type Lost } from "./CommentsProvider";
import { Sure } from "./Sure";
import { SURE_UNSENT } from "./words";

/** Replies that cannot be sent any more, as their comments were deleted elsewhere. */
export function LostReplies() {
  const { lost, forget } = useComments();
  const id = useId();
  const onLeaving = useNextCard(
    lost.map((one) => one.id),
    () => document.querySelector("h1"),
  );
  if (lost.length === 0) return null;
  return (
    <section className="export-part" aria-labelledby={id}>
      <h2 id={id}>Replies that were not sent</h2>
      <p>
        The comments they answer were deleted, so they cannot be sent. Copy what you still need.
      </p>
      <ul className="guest-comments">
        {lost.map((one) => (
          <li key={one.id}>
            <LostReply
              reply={one}
              onDelete={() => {
                onLeaving(one.id);
                forget(one.id);
              }}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function LostReply({ reply, onDelete }: { reply: Lost; onDelete: () => void }) {
  const { id, said, name = "a guest" } = reply;
  const [asks, setAsks] = useState(false);
  const card = useRef<HTMLElement>(null);
  const next = useRef<"keep" | "away" | null>(null);
  useLayoutEffect(() => {
    if (next.current === null) return;
    card.current?.querySelector<HTMLElement>(`[data-part="${next.current}"]`)?.focus();
    next.current = null;
  });
  const ask = (now: boolean) => {
    next.current = now ? "keep" : "away";
    setAsks(now);
  };
  return (
    <article ref={card} className="guest-comment" aria-labelledby={cardId(id)}>
      <h3 id={cardId(id)} tabIndex={-1}>
        To <bdi>{name}</bdi>
      </h3>
      <p className="comment-said" dir="auto">
        {said}
      </p>
      {asks ? (
        <Sure
          onKeep={() => {
            ask(false);
          }}
          onDelete={onDelete}
        >
          {SURE_UNSENT}
        </Sure>
      ) : (
        <div className="actions">
          <Copy text={said} about={`to ${name}`}>
            Copy your reply
          </Copy>
          <Button
            data-part="away"
            onClick={() => {
              ask(true);
            }}
          >
            Take it away
            <span className="sr-only">{` (reply to ${name})`}</span>
          </Button>
        </div>
      )}
    </article>
  );
}
