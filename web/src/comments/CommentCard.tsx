import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { day } from "../sharing/words";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { useComments } from "./CommentsProvider";
import { Sure } from "./Sure";
import type { GuestComment, Reply } from "./types";
import { failedWords, faultIn, isWaiting, SURE_UNSENT } from "./words";

/** The id of what names a card, to give it the focus. */
export const cardId = (id: number) => `comment-${id}`;

interface Props {
  comment: GuestComment;
  /** The words that it is about. */
  about: ReactNode;
  /** As deep as the card is in its page. */
  level: 3 | 4;
  /** Asked for something that takes the card out of its list. What it returns takes that back. */
  onLeaving: () => () => void;
}

/** Which of these is to have the focus, once it is there. */
type Part = "field" | "reply" | "keep" | "away" | "delete" | `delete ${number}`;

/** One comment with the replies to it, and what can be done with it. All of it is only text. */
export function CommentCard({ comment, about, level, onLeaving }: Props) {
  const { id, name, said, written_at, replies } = comment;
  const { askedOf, draftOf, change, reply, dealWith, remove, removeReply, forget } = useComments();
  /** What the card asks about before it is deleted. */
  const [deletes, setDeletes] = useState<"all" | "unsent" | Reply | null>(null);
  const [fault, setFault] = useState<string | null>(null);
  const [news, setNews] = useState("");
  const card = useRef<HTMLElement>(null);
  /** `late`: after an answer that took its time. */
  const next = useRef<{ part: Part; late?: true } | null>(null);
  useLayoutEffect(() => {
    if (next.current === null) return;
    const { part, late } = next.current;
    const target = card.current?.querySelector<HTMLElement>(`[data-part="${part}"]`);
    if (!target) return;
    next.current = null;
    const { activeElement: active } = document;
    // Whoever has gone somewhere else meanwhile stays there.
    if (!late || active === document.body || card.current?.contains(active)) target.focus();
  });

  const asked = askedOf(id);
  const isBusy = asked?.code === null;
  const draft = draftOf(id);
  const isUnsent = draft.said.trim() !== "";
  const isDeleted = comment.isDeleted === true;
  // Once it is there it stays, also when it is emptied, or the focus would go with it.
  const [hasLost, setHasLost] = useState(false);
  if (isDeleted && isUnsent && !hasLost) setHasLost(true);
  const Heading = `h${level}` as const;
  const whose = <span className="sr-only">{` (comment of ${name})`}</span>;

  const send = async () => {
    const wrong = faultIn(draft.said);
    setFault(wrong);
    if (wrong !== null) {
      card.current?.querySelector("textarea")?.focus();
      return;
    }
    setNews("");
    if (!(await reply(id))) return;
    next.current = { part: "reply", late: true };
    setNews("Your reply was sent.");
  };
  const askFor = (what: "all" | "unsent" | Reply) => {
    next.current = { part: "keep" };
    setDeletes(what);
  };
  const keep = () => {
    if (deletes === "unsent") next.current = { part: "away" };
    else if (deletes === "all" || deletes === null) next.current = { part: "delete" };
    else next.current = { part: `delete ${deletes.id}` };
    setDeletes(null);
  };
  const takeAway = () => {
    onLeaving();
    forget(id);
  };
  const deleteIt = async () => {
    if (deletes === "unsent") takeAway();
    else if (deletes === "all") {
      const stays = onLeaving();
      if (!(await remove(id))) stays();
    } else if (deletes !== null) {
      setNews("");
      if (!(await removeReply(id, deletes.id))) return;
      next.current = { part: "reply", late: true };
      setDeletes(null);
      setNews("Your reply was deleted.");
    }
  };
  const sure = (words: string) => (
    <Sure isBusy={isBusy} onKeep={keep} onDelete={() => void deleteIt()}>
      {words}
    </Sure>
  );

  return (
    <article ref={card} className="guest-comment" aria-labelledby={cardId(id)}>
      <Heading id={cardId(id)} tabIndex={-1} dir="auto">
        {name}
      </Heading>
      <p className="quiet">{day(written_at)}</p>
      {about}
      <p className="comment-said" dir="auto">
        {said}
      </p>
      {replies.map((one) => (
        <div key={one.id} className="guest-comment-reply">
          <p className="quiet">You replied, {day(one.written_at)}</p>
          <p className="comment-said" dir="auto">
            {one.said}
          </p>
          {isDeleted ? null : typeof deletes === "object" && deletes?.id === one.id ? (
            sure("Delete this reply? The guest no longer sees it either.")
          ) : (
            <button
              type="button"
              className="link-button"
              data-part={`delete ${one.id}`}
              aria-disabled={isBusy || undefined}
              onClick={() => {
                if (!isBusy) askFor(one);
              }}
            >
              Delete reply
              <span className="sr-only">{` to ${name}`}</span>
            </button>
          )}
        </div>
      ))}
      {(isDeleted ? hasLost : draft.isOpen) && (
        <ReplyForm
          to={name}
          said={draft.said}
          fault={fault}
          isBusy={isBusy}
          isDeleted={isDeleted}
          onChange={(words) => {
            setFault(null);
            change(id, { said: words });
          }}
          onSend={() => void send()}
          onClose={() => {
            setFault(null);
            next.current = { part: "reply" };
            change(id, { isOpen: false });
          }}
        />
      )}
      {asked !== undefined && asked.code !== null && (
        <p className="guest-comment-failed" role="alert">
          <Icon name="attention" />
          <span>{failedWords(asked.work, asked.code)}</span>
        </p>
      )}
      {isDeleted ? (
        <>
          <p className="guest-comment-failed" role="alert">
            <Icon name="attention" />
            <span>
              This comment was deleted meanwhile
              {hasLost ? ", so your reply cannot be sent. Copy it if you still need it." : "."}
            </span>
          </p>
          {deletes === "unsent" ? (
            sure(SURE_UNSENT)
          ) : (
            <div>
              <Button
                data-part="away"
                onClick={() => {
                  if (isUnsent) askFor("unsent");
                  else takeAway();
                }}
              >
                Take it away
                {whose}
              </Button>
            </div>
          )}
        </>
      ) : deletes === "all" ? (
        sure(
          [
            replies.length === 0
              ? "Delete this comment?"
              : "Delete this comment and what you replied?",
            "The guest no longer sees it either, and it cannot be brought back.",
            isUnsent ? "The reply that you have not sent goes with it." : "",
          ]
            .join(" ")
            .trim(),
        )
      ) : (
        <div className="share-actions">
          {!draft.isOpen && (
            <button
              type="button"
              className="link-button"
              data-part="reply"
              onClick={() => {
                next.current = { part: "field" };
                setNews("");
                change(id, { isOpen: true });
              }}
            >
              {isUnsent ? "Go on with your reply" : "Reply"}
              {whose}
            </button>
          )}
          <button
            type="button"
            className="link-button"
            aria-disabled={isBusy || undefined}
            onClick={() => {
              if (isBusy) return;
              const stays = onLeaving();
              void dealWith(id, isWaiting(comment)).then((isDone) => {
                if (!isDone) stays();
              });
            }}
          >
            {isWaiting(comment) ? "Dealt with" : "Not dealt with"}
            {whose}
          </button>
          <button
            type="button"
            className="link-button"
            data-part="delete"
            aria-disabled={isBusy || undefined}
            onClick={() => {
              if (!isBusy) askFor("all");
            }}
          >
            Delete
            {whose}
          </button>
        </div>
      )}
      <p className="sr-only" role="status">
        {news}
      </p>
    </article>
  );
}

function ReplyForm(props: {
  to: string;
  said: string;
  fault: string | null;
  isBusy: boolean;
  /** Then it can only be read and copied, or gone on with. */
  isDeleted: boolean;
  onChange: (said: string) => void;
  onSend: () => void;
  onClose: () => void;
}) {
  const { to, said, fault, isBusy, isDeleted, onChange, onSend, onClose } = props;
  const id = useId();
  return (
    <form
      className="guest-comment-form"
      aria-label={`Reply to ${to}`}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!isBusy && !isDeleted) onSend();
      }}
    >
      <label htmlFor={id}>Your reply</label>
      <textarea
        id={id}
        data-part="field"
        rows={4}
        dir="auto"
        value={said}
        aria-describedby={`${id}-help`}
        aria-invalid={fault !== null || undefined}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      <p id={`${id}-help`} className={fault === null ? "quiet" : "field-error"}>
        {fault === null ? (
          isDeleted ? (
            "It is not sent."
          ) : (
            "Only this guest sees it, on the device they wrote from."
          )
        ) : (
          <span role="alert">{fault}</span>
        )}
      </p>
      {!isDeleted && (
        <div className="actions">
          <Button kind="main" type="submit" busy={isBusy}>
            Send
          </Button>
          <Button onClick={onClose}>Not now</Button>
        </div>
      )}
    </form>
  );
}

/**
 * For a list from which cards go: the focus goes on to the one that comes next, or to what
 * `orElse` finds. Whoever is somewhere else by then stays there.
 */
export function useNextCard(ids: readonly number[], orElse: () => HTMLElement | null | undefined) {
  const leaving = useRef(new Map<number, number>());
  useLayoutEffect(() => {
    for (const [id, at] of leaving.current) {
      if (ids.includes(id)) continue;
      leaving.current.delete(id);
      if (document.activeElement !== document.body) continue;
      const next = ids[Math.min(at, ids.length - 1)];
      (next === undefined ? orElse() : document.getElementById(cardId(next)))?.focus();
    }
  });
  return (id: number) => {
    leaving.current.set(id, ids.indexOf(id));
    return () => {
      leaving.current.delete(id);
    };
  };
}
