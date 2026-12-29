import { useDeferredValue, useId, useMemo, useRef } from "react";
import { Button } from "../ui/Button";
import { canBeFound } from "./form";
import type { Formatter, Preview as Lines, Run } from "./formatter";
import { kinds, labelIn } from "./kinds";
import { Runs } from "./Runs";
import { alwaysListed } from "./SourceForm";
import type { Content, FieldName } from "./types";

interface Props {
  content: Content;
  /** Null while it loads. */
  formatter: Formatter | "failed" | null;
  tryAgain: () => void;
  /** Whether whoever sees it can fill something in. */
  editable: boolean;
}

const id = 1; // of a source that may have none yet

interface Shown {
  lines: Lines;
  /** For what is left out of the bibliography: the fields that would each change that. */
  missing: string[];
}

function show(content: Content, formatter: Formatter): Shown {
  const { kind, fields, always_listed } = content;
  const lines = formatter.preview({ id, kind, fields, always_listed });
  if (!lines.left_out) return { lines, missing: [] };
  // The formatter knows the rule, so it is asked instead of having it here once more.
  const missing = [...kinds[kind].fields, ...kinds[kind].more]
    .map(({ field }) => field)
    .filter((field): field is Exclude<FieldName, "author"> => helps.has(field))
    .filter((field) => {
      const value = field === "URL" ? "https://example.org/" : "1";
      const filled = { ...fields, [field]: value };
      return !formatter.preview({ id, kind, fields: filled, always_listed }).left_out;
    })
    .map((field) => `“${labelIn(kind, field)}”`);
  return { lines, missing };
}

/** What can make a source one that readers can look up. */
const helps = new Set<FieldName>(["archive", "publisher", "container-title", "number", "URL"]);
const either = new Intl.ListFormat("en-US", { type: "disjunction" });

/** How a source is printed, in the typeface of the book. */
export function Preview({ content, formatter, tryAgain, editable }: Props) {
  const title = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  // The letters that are typed come before it.
  const now = useDeferredValue(content);
  const shown = useMemo(() => {
    if (formatter === null || formatter === "failed" || !canBeFound(now)) return null;
    try {
      return show(now, formatter);
    } catch (error) {
      console.error(error);
      return "failed";
    }
  }, [now, formatter]);

  let body;
  if (formatter === "failed")
    body = (
      <>
        <p>
          The preview could not be loaded.{" "}
          {editable && "You can still fill in the form and save it."}
        </p>
        <Button
          onClick={() => {
            heading.current?.focus(); // this button goes away meanwhile
            tryAgain();
          }}
        >
          Try again
        </Button>
      </>
    );
  else if (shown === "failed") body = <p>This cannot be shown just now.</p>;
  else if (shown === null)
    body = (
      <p className="quiet">
        {canBeFound(now)
          ? "Getting it ready"
          : "It appears here as you fill in the form, just as the book prints it."}
      </p>
    );
  else {
    const { lines, missing } = shown;
    body = (
      <dl className="source-printed">
        <Line name="First footnote" runs={lines.full} />
        <Line name="Later footnotes" runs={lines.later} />
        {lines.left_out ? (
          <div>
            <dt>Bibliography</dt>
            <dd className="source-left-out">
              <p>
                Not listed. Chicago leaves out what readers have no way to look up themselves, and
                has it only in the footnotes.
              </p>
              {editable && (
                <p>
                  {missing.length > 0
                    ? `To list it, fill in ${either.format(missing)}, or tick “${alwaysListed}”.`
                    : `To list it, tick “${alwaysListed}”.`}
                </p>
              )}
            </dd>
          </div>
        ) : (
          <Line name="Bibliography" runs={lines.entry} hangs />
        )}
      </dl>
    );
  }
  return (
    <section className="source-preview" aria-labelledby={title}>
      <h2 ref={heading} id={title} tabIndex={-1}>
        How it is printed
      </h2>
      {body}
    </section>
  );
}

function Line({ name, runs, hangs = false }: { name: string; runs: Run[]; hangs?: boolean }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd dir="auto" className={hangs ? "source-print source-hangs" : "source-print"}>
        <Runs runs={runs} />
      </dd>
    </div>
  );
}
