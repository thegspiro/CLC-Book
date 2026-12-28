import { useSession } from "../session";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";
import { useOutline } from "./outline";
import { useRestoredMeanwhile } from "./Restored";
import { findPiece, isPart, numbered } from "./tree";
import { typedAhead, useCalledOff } from "./typedAhead";

/**
 * What was typed on the way to a chapter where nobody went after all. It is over every screen, at
 * the top, as what went wrong is at the bottom. In that chapter it goes into the text. What came of
 * restoring on a page that was left is there too.
 */
export function CalledOff() {
  const { state } = useSession();
  const { outline } = useOutline();
  const all = useCalledOff();
  const restored = useRestoredMeanwhile();
  if (state.status !== "in") return null;
  const theirs = all.filter(({ user }) => user === state.me.user_key);
  if (theirs.length === 0 && restored === null) return null;
  const nameOf = (path: string) => {
    const id = Number(path.split("/")[2]);
    const entry = outline === null ? undefined : findPiece(outline, id)?.entry;
    return entry === undefined || isPart(entry) ? "another page" : `“${numbered(entry)}”`;
  };
  return (
    <div className="float float-top">
      {restored !== null && (
        <section aria-label="Restored meanwhile" className="held-notices">
          {restored}
        </section>
      )}
      {theirs.length > 0 && (
        <section aria-label="Typed for another page" className="held-notices">
          {theirs.map((one) => (
            <Notice key={one.path} tone="attention">
              <p role="status">
                You typed this for {nameOf(one.path)}. It is not in any text. Copy it if you want to
                keep it. If you open that page again, it goes in there.
              </p>
              <p className="held-words">{one.words}</p>
              <Button
                onClick={() => {
                  typedAhead.close(one);
                }}
              >
                Close
              </Button>
            </Notice>
          ))}
        </section>
      )}
    </div>
  );
}
