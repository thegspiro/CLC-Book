import type { Editor } from "@tiptap/core";
import { useEffect, useId, useRef, useState } from "react";
import { useMe } from "../session";
import { useSubjects } from "../subjects/SubjectsProvider";
import { Button } from "../ui/Button";
import { titled } from "../writing/tree";
import { counted } from "../writing/words";
import { CommentCard, useNextCard } from "./CommentCard";
import { useComments } from "./CommentsProvider";
import { wordsInText, type Range } from "./inText";
import type { GuestComment } from "./types";
import { isWaiting } from "./words";

interface Props {
  piece: number;
  /** With the text as it is now. */
  editor: Editor | null;
  /** To the words that a comment is about. */
  onGo: (words: Range) => void;
}

/** Beside a chapter: what guests wrote about it, or a section of it, and still waits. */
export function ChapterComments(props: Props) {
  // Nobody else is told that there are any.
  return useMe().role === "admin" ? <Waiting {...props} /> : null;
}

function Waiting({ piece, editor, onGo }: Props) {
  const { chapter, openChapter, loadChapter } = useComments();
  const isKnown = chapter.piece === piece;
  useEffect(() => {
    openChapter(piece);
  });
  const waiting = isKnown ? (chapter.comments ?? []).filter(isWaiting) : [];
  const section = useRef<HTMLElement>(null);
  const around = useRef<Element | null>(null);
  const onLeaving = useNextCard(
    waiting.map(({ id }) => id),
    () => around.current?.querySelector("button"),
  );
  const id = useId();
  if (isKnown && chapter.error !== null)
    return (
      <div className="guest-comments-beside">
        <p className="quiet">The comments of guests could not be looked up.</p>
        <div>
          <Button onClick={() => void loadChapter(piece)}>Try again</Button>
        </div>
      </div>
    );
  if (waiting.length === 0) return null;
  return (
    <section ref={section} className="guest-comments-beside" aria-labelledby={id}>
      <h3 id={id}>{counted(waiting.length, "comment")} from guests</h3>
      <ul className="guest-comments">
        {waiting.map((comment) => (
          <li key={comment.id}>
            <CommentCard
              comment={comment}
              level={4}
              about={<About {...{ comment, editor, onGo }} />}
              onLeaving={() => {
                around.current = section.current?.parentElement?.closest("section, dialog") ?? null;
                onLeaving(comment.id);
              }}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function About(props: Omit<Props, "piece"> & { comment: GuestComment }) {
  const { comment, editor, onGo } = props;
  const { part, is_whole, words } = comment;
  const { subjects, reload } = useSubjects(false);
  const [isMissing, setMissing] = useState(false);
  if (is_whole)
    return (
      <p className="quiet">
        {part !== null && part.heading_id !== null
          ? `About all of “${titled(part.title)}”`
          : "About the whole chapter"}
      </p>
    );
  const go = async () => {
    if (editor === null) return;
    let found = wordsInText(editor.state.doc, comment, subjects ?? []);
    if (found === null && subjects === null) {
      // The guest may have read a published name, and nobody asked for those yet.
      const all = await reload();
      if (editor.isDestroyed) return;
      found = wordsInText(editor.state.doc, comment, all ?? []);
    }
    setMissing(found === null);
    if (found !== null) onGo(found);
  };
  return (
    <>
      <button
        type="button"
        className="guest-comment-go"
        aria-disabled={editor === null || undefined}
        onClick={() => void go()}
      >
        <span className="sr-only">Go to these words: </span>
        <span className="guest-comment-words" dir="auto">
          {words}
        </span>
      </button>
      <p className="quiet" role="status">
        {isMissing && "These words are not in the chapter any more."}
      </p>
    </>
  );
}
