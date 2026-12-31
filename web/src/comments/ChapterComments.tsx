import type { Editor } from "@tiptap/core";
import { useEffect, useId, useRef, useState } from "react";
import { useMe } from "../session";
import { useSubjects } from "../subjects/SubjectsProvider";
import { useMedia } from "../useMedia";
import { Button } from "../ui/Button";
import { titled } from "../writing/tree";
import { counted } from "../writing/words";
import { CommentCard, useNextCard } from "./CommentCard";
import { useComments } from "./CommentsProvider";
import { CommentWords } from "./CommentWords";
import { wordsInText, type Range } from "./inText";
import type { GuestComment } from "./types";
import { countOf, isWaiting } from "./words";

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
  const n = countOf(waiting);
  return (
    <section ref={section} className="guest-comments-beside" aria-labelledby={id}>
      <h3 id={id}>{n === 0 ? "Comments" : counted(n, "comment")} from guests</h3>
      <ul className="guest-comments">
        {waiting.map((comment) => (
          <li key={comment.id}>
            <CommentCard
              comment={comment}
              level={4}
              about={<About {...{ comment, editor, onGo }} />}
              onLeaving={() => {
                around.current = section.current?.parentElement?.closest("section, dialog") ?? null;
                return onLeaving(comment.id);
              }}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

const NOT_FOUND =
  "These words were not found in the chapter. They may have been changed, or a name in them.";
const NOT_READ = "These words could not be looked for just now. Try again.";

/** Of all cards: only the last press leads somewhere. */
let presses = 0;

function About(props: Omit<Props, "piece"> & { comment: GuestComment }) {
  const { comment, editor, onGo } = props;
  const { part, is_whole } = comment;
  const { subjects, reload } = useSubjects(false);
  const { say } = useComments();
  const hasFinger = useMedia("(any-pointer: coarse)");
  const [problem, setProblem] = useState<string | null>(null);
  const isShown = useRef(false);
  useEffect(() => {
    isShown.current = true;
    return () => {
      isShown.current = false;
    };
  }, []);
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
    const mine = ++presses;
    setProblem(null);
    const { state } = editor;
    let found = wordsInText(state.doc, comment, subjects ?? []);
    let isRead = subjects !== null;
    if (found === null && !isRead) {
      // The guest may have read a published name, and nobody asked for those yet.
      const active = document.activeElement;
      const all = await reload();
      if (mine !== presses || !isShown.current || editor.isDestroyed) return;
      // Nobody who has gone on meanwhile is taken away from there.
      if (editor.state !== state || document.activeElement !== active) return;
      isRead = all !== null;
      found = wordsInText(state.doc, comment, all ?? []);
    }
    if (found === null) {
      setProblem(isRead ? NOT_FOUND : NOT_READ);
      return;
    }
    onGo(found);
    // With a finger the text does not take the focus, which would tell.
    if (hasFinger) say("The words are shown in the text.");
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
          <CommentWords comment={comment} />
        </span>
      </button>
      <p className="quiet" role="status">
        {problem}
      </p>
    </>
  );
}
