import { useMemo, useState } from "react";
import { Link } from "react-router";
import { Icon } from "../ui/Icon";
import type { Version } from "./types";
import { daysOf, fromOf, whyOf } from "./versions";
import { counted } from "./words";

interface Props {
  versions: readonly Version[];
  /** When the list was read, for "today" and "yesterday". */
  now: number;
  /** Those that are on the page. */
  chosen: ReadonlySet<number>;
  hrefOf: (version: Version) => string;
  onChoose?: () => void;
}

/** By day. Of an hour of writing the last one, and the others when they are asked for. */
export function VersionList({ versions, now, chosen, hrefOf, onChoose }: Props) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  /** It had the focus last, which it would lose if it were folded when newer ones come. */
  const [focused, setFocused] = useState<number | null>(null);
  const days = useMemo(() => {
    const shown = focused === null ? chosen : new Set([...chosen, focused]);
    return daysOf(versions, now, open, shown);
  }, [versions, now, open, chosen, focused]);
  const toggle = (hour: string) => {
    const next = new Set(open);
    if (!next.delete(hour)) next.add(hour);
    setOpen(next);
  };
  return (
    <div className="version-days">
      {days.map(({ key, label, rows }) => (
        <section key={key} aria-label={label}>
          <h3>{label}</h3>
          <ul>
            {rows.map((row) =>
              row.is === "more" ? (
                <li key={row.hour}>
                  <button
                    type="button"
                    className="version-more"
                    aria-expanded={row.isOpen}
                    onClick={() => {
                      toggle(row.hour);
                    }}
                  >
                    <Icon name={row.isOpen ? "down" : "right"} />
                    {`${row.count} more ${row.span}`}
                  </button>
                </li>
              ) : (
                <li key={row.version.id}>
                  <Link
                    className="version-row"
                    to={hrefOf(row.version)}
                    aria-current={chosen.has(row.version.id) ? "true" : undefined}
                    onClick={onChoose}
                    onFocus={() => {
                      setFocused(row.version.id);
                    }}
                  >
                    <span className="version-time">{row.time}</span>
                    {row.version.name !== null && <b dir="auto">{row.version.name}</b>}
                    <span>{whyOf(row.version)}</span>
                    {row.version.from_title !== null && <span>{fromOf(row.version)}</span>}
                    <span className="version-who">{whoOf(row.version)}</span>
                  </Link>
                </li>
              ),
            )}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** "Test Admin, 4,215 words" */
export const whoOf = ({ by, words }: Version) =>
  [...(by === null ? [] : [by]), counted(words, "word")].join(", ");
