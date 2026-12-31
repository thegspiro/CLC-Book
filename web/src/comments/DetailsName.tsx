import { useEffect } from "react";
import { useMe } from "../session";
import { useComments } from "./CommentsProvider";
import { countOf, waits } from "./words";

interface Props {
  piece: number;
  /** What the button is called when nothing waits. */
  name: string;
}

/** Names the button that opens the details of a chapter, and shows how many comments wait there. */
export function DetailsName(props: Props) {
  // Nobody else is told that there are any.
  return useMe().role === "admin" ? <WithCount {...props} /> : <Name>{props.name}</Name>;
}

const Name = ({ children }: { children: string }) => <span className="sr-only">{children}</span>;

function WithCount({ piece, name }: Props) {
  const { chapter, openChapter } = useComments();
  useEffect(() => {
    openChapter(piece);
  });
  const n = chapter.piece === piece ? countOf(chapter.comments ?? []) : 0;
  if (n === 0) return <Name>{name}</Name>;
  return (
    <>
      <Name>{`${name}, ${waits(n)}`}</Name>
      <span className="guest-comments-count" aria-hidden="true">
        {n}
      </span>
    </>
  );
}
