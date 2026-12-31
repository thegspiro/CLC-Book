/** The passages that were kept of one recording, to hear, cite, and write notes about. */

import { useState } from "react";
import { useAction } from "../action";
import { attachedMessage } from "../messages";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";
import { counted } from "../writing/words";
import { PassageView } from "./PassageView";
import type { Passage, Range } from "./types";
import type { Passages } from "./usePassages";
import { rangeWords } from "./words";

export function PassageList(props: {
  passages: Passages;
  source: number;
  /** The recording and its transcript: some were kept before the recording was there. */
  files: readonly (number | undefined)[];
  /** The one that was kept a moment ago. */
  fresh: number | null;
  /** Null without a recording. */
  play: ((ms: number, until: number) => void) | null;
  onCite: (range: Range) => void;
}) {
  const { passages, source, files, fresh, play, onCite } = props;
  const { all, error, again } = passages;
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(fresh);
  if (seen !== fresh) {
    setSeen(fresh);
    setOpen(true);
  }
  if (error !== null)
    return (
      <Notice tone="error">
        <p>{attachedMessage(error)}</p>
        <Button onClick={again}>Try again</Button>
      </Notice>
    );
  const its = (all ?? [])
    .filter(({ file_id }) => files.includes(file_id))
    .sort((one, two) => one.starts - two.starts || one.ends - two.ends || one.id - two.id);
  if (its.length === 0) return null;
  const number = its.filter(({ removed }) => !removed).length;
  return (
    <details
      className="passages"
      open={open}
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary>
        <h2>{number === 0 ? "Passages" : `${counted(number, "passage")} with your notes`}</h2>
      </summary>
      <ul>
        {its.map((passage) => (
          <Item key={passage.id} {...{ passage, passages, source, play, onCite }} />
        ))}
      </ul>
    </details>
  );
}

function Item(props: {
  passage: Passage;
  passages: Passages;
  source: number;
  play: ((ms: number, until: number) => void) | null;
  onCite: (range: Range) => void;
}) {
  const { passage, passages, source, play, onCite } = props;
  const { server, put } = passages;
  const { busy, error, run } = useAction();
  if (server === null) return null;
  const times = rangeWords(passage);
  const set = (work: Promise<Passage>) =>
    run(async () => {
      put(await work);
    });
  return (
    <li>
      <h3>{times}</h3>
      {passage.removed ? (
        <div className="actions">
          <p role="status">Removed. Footnotes that cite it stay.</p>
          <Button busy={busy} onClick={() => void set(server.putPassageBack(passage.id))}>
            Put it back
          </Button>
        </div>
      ) : (
        <>
          <div className="actions">
            {play !== null && (
              <Button
                aria-label={`Play ${times}`}
                onClick={() => {
                  play(passage.starts * 1000, passage.ends);
                }}
              >
                Play
              </Button>
            )}
            <Button
              aria-label={`Cite ${times}`}
              onClick={() => {
                onCite(passage);
              }}
            >
              Cite
            </Button>
            {passage.can_remove && (
              <Button
                aria-label={`Remove ${times}`}
                busy={busy}
                onClick={() => void set(server.removePassage(passage.id))}
              >
                Remove
              </Button>
            )}
          </div>
          <PassageView {...{ passage, source, server, put }} />
        </>
      )}
      {error !== null && <p role="alert">{attachedMessage(error)}</p>}
    </li>
  );
}
