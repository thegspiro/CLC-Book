import { useEffect, useRef, useState } from "react";
import { useAction } from "../action";
import { messageFor } from "../messages";
import { Icon } from "../ui/Icon";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";
import { useSources } from "./SourcesProvider";
import type { Source, Version } from "./types";
import { differences } from "./words";

const moment = (time: string) =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeStyle: "short" }).format(
    new Date(time),
  );

/** How a source was before each change, folded until it is asked for. */
export function Versions({ source, isChanged }: { source: Source; isChanged: boolean }) {
  const { versions, save } = useSources();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<Version[] | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const heading = useRef<HTMLButtonElement>(null);
  const reading = useAction();
  const putting = useAction();
  const { id, revision } = source;

  const read = () =>
    reading.run(async () => {
      setList(await versions(id));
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

  const putBack = (version: Version) =>
    putting.run(async () => {
      const { kind, fields, note, always_listed } = version;
      await save(source.id, source.revision, { kind, fields, note: note ?? "", always_listed });
      setSaid(`The source is as it was on ${moment(version.created_at)}.`);
      heading.current?.focus(); // the button may be gone
    });
  const problem = reading.error ?? putting.error;
  return (
    <section className="versions" aria-labelledby="versions-title">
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
          {reading.error !== null && <Button onClick={() => void read()}>Try again</Button>}
        </Notice>
      )}
      <p role="status" className={said === null ? "sr-only" : undefined}>
        {said}
      </p>
      {open && list === null && reading.busy && <p className="quiet">Looking for them</p>}
      {open && list !== null && (
        <>
          {isChanged && (
            <p className="quiet">Save or discard your changes before you put one of these back.</p>
          )}
          <ol>
            {list
              .filter((version) => version.revision < revision)
              .map((version) => (
                <li key={version.revision}>
                  <div className="version-head">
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
                  <Then version={version} now={source} />
                </li>
              ))}
          </ol>
        </>
      )}
    </section>
  );
}

/** What was different then. */
function Then({ version, now }: { version: Version; now: Source }) {
  const found = differences(version, now);
  if (found.length === 0) return <p className="quiet">The same as now</p>;
  return (
    <dl className="facts">
      {found.map(({ label, one }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd dir="auto">{one === "" ? <i>nothing</i> : one}</dd>
        </div>
      ))}
    </dl>
  );
}
