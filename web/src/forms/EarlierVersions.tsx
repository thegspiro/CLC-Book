import { useEffect, useRef, useState } from "react";
import { useAction } from "../action";
import { ApiError } from "../api";
import { messageFor } from "../messages";
import { Icon } from "../ui/Icon";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";
import type { Difference, Saved, Way } from "./useEditor";

const moment = (time: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeStyle: "short" }).format(
    new Date(time),
  );

interface Version {
  revision: number;
  created_at: string;
  by: string | null;
}

interface Props<One, Earlier, Content> {
  way: Pick<Way<One, Content, unknown, unknown>, "isSame" | "differences" | "isOpen" | "codes">;
  one: One;
  /** Whether something typed is not saved. */
  isChanged: boolean;
  /** What of an earlier one is saved when it is put back. */
  contentOf: (version: Earlier) => Content;
  server: {
    versions: (id: number) => Promise<Earlier[]>;
    save: (id: number, revision: number, content: Content) => Promise<One>;
    reload: () => Promise<One[] | null>;
  };
  /** What it is, at the beginning of a sentence: "The source". */
  called: string;
}

/** How a record was before each change, folded until it is asked for. */
export function EarlierVersions<
  One extends Saved & Content,
  Earlier extends Version & Content,
  Content,
>(props: Props<One, Earlier, Content>) {
  const { way, one, isChanged, contentOf, server, called } = props;
  const { isSame, differences, isOpen, codes } = way;
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<Earlier[] | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const heading = useRef<HTMLButtonElement>(null);
  const reading = useAction();
  const putting = useAction();
  const { id, revision } = one;

  const read = () =>
    reading.run(async () => {
      setList(await server.versions(id));
    });
  const readNow = useRef(read);
  useEffect(() => {
    readNow.current = read;
  });
  // When it opens, and after each save, as that makes another one.
  useEffect(() => {
    if (open) void readNow.current();
  }, [open, revision]);
  if (revision === 1) return null; // it was never changed

  const putBack = (version: Earlier) =>
    putting.run(async () => {
      const wanted = contentOf(version);
      setSaid(null);
      try {
        await server.save(id, revision, wanted);
      } catch (cause) {
        if (!(cause instanceof ApiError) || ![codes.changed, codes.removed].includes(cause.code))
          throw cause;
        const now = (await server.reload())?.find((one) => one.id === id);
        if (now === undefined) throw cause;
        if (!isOpen(now)) return; // the page says so by now
        // It is so already if only the answer to the last try was lost.
        if (!isSame(now, wanted)) {
          setSaid(
            "It was changed in another place meanwhile, and is shown as it is now. Press Put back again if you still want this one.",
          );
          return;
        }
      }
      setSaid(`${called} is as it was on ${moment(version.created_at)}.`);
      heading.current?.focus(); // the button may be gone
    });
  const problem = reading.error ?? putting.error;
  return (
    <section className="source-versions" aria-labelledby="versions-title">
      <h2 id="versions-title">
        <button
          ref={heading}
          type="button"
          className="below-open"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            setSaid(null);
          }}
        >
          Earlier versions
          <Icon name={open ? "down" : "right"} />
        </button>
      </h2>
      {open && problem !== null && (
        <Notice tone="error">
          <p>{messageFor(problem)}</p>
          {reading.error !== null && (
            <Button
              onClick={() => {
                heading.current?.focus(); // this button goes away
                void read();
              }}
            >
              Try again
            </Button>
          )}
        </Notice>
      )}
      <p role="status" className={said === null ? "sr-only" : undefined}>
        {said}
      </p>
      {open && list === null && reading.busy && <p className="quiet">Looking for them</p>}
      {/* A restored backup gives every record a new number, also one that was never changed. */}
      {open && list?.length === 0 && <p className="quiet">It has not been changed yet.</p>}
      {open && list !== null && list.length > 0 && (
        <>
          {isChanged && (
            <p className="quiet">Save or discard your changes before you put one of these back.</p>
          )}
          <ol>
            {list
              .filter((version) => version.revision < revision)
              .map((version) => (
                <li key={version.revision}>
                  <div className="source-version-head">
                    <p>
                      <b>{moment(version.created_at)}</b>
                      {version.by !== null && <span className="quiet">{version.by}</span>}
                    </p>
                    {!isChanged && (
                      <button
                        type="button"
                        className="link-button"
                        aria-disabled={putting.busy || undefined}
                        onClick={() => void putBack(version)}
                      >
                        Put back{" "}
                        <span className="sr-only">the one of {moment(version.created_at)}</span>
                      </button>
                    )}
                  </div>
                  <Then found={differences(version, one)} />
                </li>
              ))}
          </ol>
        </>
      )}
    </section>
  );
}

/** What was different then. */
function Then({ found }: { found: Difference[] }) {
  if (found.length === 0) return <p className="quiet">The same as now</p>;
  return (
    <dl className="source-facts">
      {found.map(({ label, one }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd dir="auto">{one === "" ? <i>nothing</i> : one}</dd>
        </div>
      ))}
    </dl>
  );
}
