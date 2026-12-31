import { useEffect, useState } from "react";
import { Copy } from "../../sharing/Copy";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Notice } from "../../ui/Notice";
import { deleteDraft, hasText, onLeftElsewhere, readDraft } from "./drafts";

/** What a guest typed for a part that takes no comments any more. Nothing if there is nothing. */
export function UnsentText({ slug }: { slug: string }) {
  const [draft, setDraft] = useState(() => readDraft(slug));
  const [asks, setAsks] = useState(false);
  useEffect(
    () =>
      onLeftElsewhere(() => {
        setDraft(null);
      }),
    [],
  );
  const keep = () => {
    setAsks(false);
  };
  if (draft === null || !hasText(draft)) return null;
  const { about, said } = draft;
  return (
    <div className="comment-end">
      <Notice tone="attention">
        <p role="alert">Comments can no longer be sent for this page. This is what you typed:</p>
        <div className="comment-text">
          {about !== null && <blockquote>{about.words}</blockquote>}
          <p className="comment-said">{said}</p>
        </div>
        <Copy text={said}>Copy your comment</Copy>
        <Button
          onClick={() => {
            setAsks(true);
          }}
        >
          Delete it
        </Button>
      </Notice>
      {/* It can come up right under a second press of Send. */}
      {asks && (
        <Dialog title="Delete what you typed?" onClose={keep}>
          <div className="actions">
            <Button
              onClick={() => {
                deleteDraft(slug);
                setDraft(readDraft(slug));
                keep();
              }}
            >
              Delete
            </Button>
            <Button kind="main" data-focus="" onClick={keep}>
              Keep it
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
