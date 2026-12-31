import { useEffect, useRef } from "react";
import { Link, useSearchParams } from "react-router";
import { CommentList } from "../comments/CommentList";
import { useComments } from "../comments/CommentsProvider";
import { LostReplies } from "../comments/LostReplies";
import { LIST } from "../comments/words";
import { messageFor } from "../messages";
import { Button } from "../ui/Button";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { useOnce } from "../useOnce";
import { titled } from "../writing/tree";

/** /sharing/comments, and with ?part= only those about one part */
export function Comments() {
  const { every, load } = useComments();
  const { comments, error } = every;
  const [search] = useSearchParams();
  const part = search.get("part");
  useOnce(load);
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  });
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === "visible") void latest.current();
    };
    document.addEventListener("visibilitychange", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
    };
  }, []);

  const shown =
    part === null ? comments : (comments?.filter((one) => `${one.part?.id}` === part) ?? null);
  const title = shown?.[0]?.part?.title;
  return (
    <Layout menu account>
      <div className="export">
        <div className="share-head">
          <Title about={part ?? "all"}>Comments</Title>
          <p>
            Guests see only their own comments, and what you reply to them. “Dealt with” is only for
            you, and they are not told of it.
          </p>
          {part !== null && title !== undefined && <p>Here are only those on “{titled(title)}”.</p>}
          <div className="share-actions">
            {part !== null && (
              <Link className="link link-tall" to={LIST}>
                All comments
              </Link>
            )}
            <Link className="link link-tall" to="/sharing">
              Back to Sharing
            </Link>
          </div>
        </div>
        {error !== null && (
          <Notice tone={comments === null ? "error" : "attention"}>
            <p>
              {comments === null
                ? "The comments could not be looked up."
                : "This list may be out of date."}{" "}
              {messageFor(error)}
            </p>
            <Button onClick={() => void load()}>Try again</Button>
          </Notice>
        )}
        {comments === null && error === null && (
          <p className="loading" role="status">
            Looking up the comments
          </p>
        )}
        {part === null && <LostReplies />}
        {shown !== null && (
          <CommentList
            key={part}
            comments={shown}
            empty={
              part === null
                ? "There are no comments yet. Guests can write them in every part that is set to Guests."
                : "There are no comments on this part."
            }
          />
        )}
      </div>
    </Layout>
  );
}
