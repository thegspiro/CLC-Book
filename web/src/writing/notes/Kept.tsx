/** In a footnote that cites a recording: what is said from its start to its end, and notes. */

import { useAction } from "../../action";
import { keepNote, keptNote } from "../../attached/kept";
import type { SourceFile, Passage } from "../../attached/types";
import { PassageView } from "../../attached/PassageView";
import { usePassages } from "../../attached/usePassages";
import { heardIn } from "../../attached/AttachedProvider";
import { rangeWords, timeWords } from "../../attached/words";
import { attachedMessage } from "../../messages";
import { useMe } from "../../session";
import { Button } from "../../ui/Button";

interface Props {
  source: number;
  /** Those of the source that are not removed. */
  files: readonly SourceFile[];
  starts: number;
  /** Null where only one time stands. */
  ends: number | null;
}

export function Kept({ source, files, starts, ends }: Props) {
  const { all, error, again, put, change, add, server } = usePassages(source);
  const { user_key } = useMe();
  const { busy, error: failed, run } = useAction();
  // A recording and its transcript are one.
  const heard = [...new Set(files.map((file) => heardIn(files, file)))].flatMap((id) => {
    const file = files.find((one) => one.id === id);
    return file === undefined ? [] : [file];
  });
  if (server === null) return null;
  if (error !== null)
    return (
      <div className="note-kept">
        <p role="alert">{attachedMessage(error)}</p>
        <Button onClick={again}>Try again</Button>
      </div>
    );
  if (all === null) return null;
  /** The same for a recording and its transcript, whichever was there when it was kept. */
  const heardOf = ({ file_id }: Passage) => {
    const file = files.find(({ id, recording_id }) => id === file_id || recording_id === file_id);
    return (file === undefined ? null : heardIn(files, file)) ?? file_id;
  };
  const noteOf = ({ id, note }: Passage) => keptNote(user_key, id)?.note ?? note;
  const there = all.filter(({ removed }) => !removed);
  const its = there.filter((one) => one.starts === starts && one.ends === ends);
  // One of them can be kept while the other is not yet.
  const missing = heard.filter(({ id }) => !its.some((one) => heardOf(one) === id));
  const isSeveral = heard.length > 1 || its.length > 1;
  return (
    <div className="note-kept">
      {its.map((passage) => (
        <section key={passage.id} aria-label={`Passage ${rangeWords(passage)}`}>
          {isSeveral && (
            <p className="quiet" dir="auto">
              {files.find(({ id }) => id === passage.file_id)?.file_name ?? "A removed recording"}
            </p>
          )}
          <PassageView {...{ passage, source, server, change }} />
        </section>
      ))}
      {missing.length > 0 &&
        (ends === null ? (
          <p className="quiet">
            {`Type the end as well, such as ${rangeWords({ starts, ends: starts + 30 })}, to keep what is said there and your notes.`}
          </p>
        ) : ends <= starts ? (
          <p className="quiet">
            {`It ends before it begins, at ${timeWords(starts * 1000)}, so what is said there cannot be kept.`}
          </p>
        ) : (
          missing.map((file) => {
            const range = { starts, ends };
            const near = nearest(
              there.filter((one) => heardOf(one) === file.id && noteOf(one) !== ""),
              range,
            );
            const of = isSeveral ? ` of ${file.file_name}` : "";
            return (
              <div key={file.id}>
                <Button
                  busy={busy}
                  onClick={() => {
                    void run(async () => {
                      const made = await add(file.id, range, near?.id ?? null);
                      // Also what was typed there and is not saved yet.
                      const typed = near === null ? null : keptNote(user_key, near.id);
                      if (typed !== null && made.note === near?.note)
                        keepNote(user_key, made.id, { before: made.note, note: typed.note });
                      put(made);
                    });
                  }}
                >
                  {`Keep the words${of} and add notes`}
                </Button>
                {near !== null && (
                  <p className="quiet">{`Your notes from ${rangeWords(near)} are copied to it.`}</p>
                )}
              </div>
            );
          })
        ))}
      {failed !== null && <p role="alert">{attachedMessage(failed)}</p>}
    </div>
  );
}

/** The one that this overlaps the most, as when the time in a footnote was changed. */
function nearest(
  all: readonly Passage[],
  { starts, ends }: { starts: number; ends: number },
): Passage | null {
  let [best, most]: [Passage | null, number] = [null, 0];
  for (const one of all) {
    const shared = Math.min(one.ends, ends) - Math.max(one.starts, starts);
    if (shared > most) [best, most] = [one, shared];
  }
  return best;
}
