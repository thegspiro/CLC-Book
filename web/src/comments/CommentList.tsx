import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Icon } from "../ui/Icon";
import { titled } from "../writing/tree";
import { counted } from "../writing/words";
import { CommentCard, useNextCard } from "./CommentCard";
import type { GuestComment } from "./types";
import { around, isWaiting } from "./words";

const idsOf = (comments: readonly GuestComment[]) => comments.map(({ id }) => id);
const toHeading = () => document.querySelector("h1");

/** Those that wait, by the part they are about, and those that are dealt with folded away. */
export function CommentList(props: {
  comments: readonly GuestComment[];
  /** What is said if there are none at all. */
  empty: string;
}) {
  const { comments, empty } = props;
  const waiting = comments.filter(isWaiting);
  const others = comments.filter((one) => !isWaiting(one));
  const [isOpen, setOpen] = useState(false);
  const id = useId();
  const fromWaiting = useNextCard(idsOf(waiting), toHeading);
  const fromOthers = useNextCard(isOpen ? idsOf(others) : [], toHeading);
  return (
    <>
      {waiting.length === 0 && <p>{comments.length === 0 ? empty : "No comment waits for you."}</p>}
      <Groups comments={waiting} onLeaving={fromWaiting} />
      {others.length > 0 && (
        <div>
          <button
            type="button"
            className="below-open"
            aria-expanded={isOpen}
            aria-controls={isOpen ? id : undefined}
            onClick={() => {
              setOpen(!isOpen);
            }}
          >
            <Icon name={isOpen ? "down" : "right"} />
            {counted(others.length, "comment")} dealt with
          </button>
          {isOpen && (
            <div id={id} className="guest-comments-done">
              <Groups comments={others} note="dealt with" onLeaving={fromOthers} />
            </div>
          )}
        </div>
      )}
    </>
  );
}

function Groups(props: {
  comments: readonly GuestComment[];
  /** Said after the title of each part, as the same part can be there twice. */
  note?: string;
  onLeaving: (id: number) => void;
}) {
  const { comments, note, onLeaving } = props;
  // In the order in which they came, which is that of the outline.
  const groups = new Map<number | null, GuestComment[]>();
  for (const one of comments) {
    const key = one.part?.id ?? null;
    groups.set(key, [...(groups.get(key) ?? []), one]);
  }
  return [...groups].map(([key, all]) => {
    const part = all[0]?.part ?? null;
    return (
      <Group
        key={key ?? "gone"}
        note={note}
        title={part === null ? "No longer shared" : titled(part.title)}
      >
        {part === null ? (
          <p>These parts are no longer in the book, or were taken off the list.</p>
        ) : (
          part.piece_id !== null && (
            <p>
              <Link
                className="link link-tall"
                to={`/write/${part.piece_id}${part.heading_id === null ? "" : `#${part.heading_id}`}`}
              >
                Open the text
                <span className="sr-only">{` of ${titled(part.title)}`}</span>
              </Link>
            </p>
          )
        )}
        <ul className="guest-comments">
          {all.map((comment) => (
            <li key={comment.id}>
              <CommentCard
                comment={comment}
                level={3}
                about={<About comment={comment} />}
                onLeaving={() => {
                  onLeaving(comment.id);
                }}
              />
            </li>
          ))}
        </ul>
      </Group>
    );
  });
}

function Group(props: { title: string; note: string | undefined; children: ReactNode }) {
  const { title, note, children } = props;
  const id = useId();
  return (
    <section className="export-part" aria-labelledby={id}>
      <h2 id={id}>
        {title}
        {note !== undefined && <span className="sr-only">{` (${note})`}</span>}
      </h2>
      {children}
    </section>
  );
}

/** The words, with a little of what stood around them. */
function About({ comment }: { comment: GuestComment }) {
  const { part, part_title, is_whole, is_gone, words } = comment;
  const { before, after } = around(comment);
  return (
    <>
      {part === null && <p className="quiet">In “{titled(part_title)}”</p>}
      {is_whole ? (
        <p className="quiet">About the whole part</p>
      ) : (
        <blockquote className="guest-comment-words" dir="auto">
          {before}
          <mark>{words}</mark>
          {after}
        </blockquote>
      )}
      {is_gone && <p className="quiet">These words are no longer in the published text.</p>}
    </>
  );
}
