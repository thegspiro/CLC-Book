import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "../ui/Icon";
import { NoteField } from "./NoteField";
import { HEADING_NOTE_LENGTH } from "./notes";
import type { Stored } from "./sent";
import type { Status } from "./types";
import { counted, statuses } from "./words";

/** What the panel tells about: a section, a topic, or the piece itself. */
export interface About {
  /** Another one has another key. */
  key: string;
  title: string;
  /** Where it stands, as in "In 1. A rented hall". */
  where: string | null;
  status: Status;
  words: number;
  note: string;
}

interface Props {
  about: About;
  editable: boolean;
  onStatus: (status: Status) => void;
  /** At every key. Each time the person comes to the field is another visit. */
  onNote: (note: string, visit: number) => Stored;
  children?: ReactNode;
}

export function SidePanel({ about, editable, onStatus, onNote, children }: Props) {
  const id = useId();
  const { title, where, status, words } = about;
  return (
    <div className="about">
      <div>
        <h3 className="about-title" dir="auto">
          {title}
        </h3>
        {where !== null && <p className="quiet">{where}</p>}
      </div>
      <div className="about-line">
        <label htmlFor={`${id}-status`}>Status</label>
        <span className="status">
          <select
            id={`${id}-status`}
            className={`status-${status}`}
            disabled={!editable}
            value={status}
            onChange={(event) => {
              onStatus(event.target.value as Status);
            }}
          >
            {Object.entries(statuses).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
          <Icon name="down" />
        </span>
      </div>
      <p>{counted(words, "word")}</p>
      <NoteField
        key={about.key}
        {...{ editable, label: "Note", value: about.note, rows: 5, limit: HEADING_NOTE_LENGTH }}
        help="Only for planning. It is never printed."
        onChange={onNote}
      />
      {children}
    </div>
  );
}

/** After the last key, this long until a note of the outline is sent. */
const SETTLED_MS = 1_000;

/** Calls `send` with the last value some time after it, and when the screen goes. */
export function useSettled<T>(send: (value: T) => void) {
  const latest = useRef(send);
  const waiting = useRef<{ value: T } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useLayoutEffect(() => {
    latest.current = send;
  });
  const settle = () => {
    clearTimeout(timer.current);
    const last = waiting.current;
    waiting.current = null;
    if (last !== null) latest.current(last.value);
  };
  const [stable] = useState(() => ({
    settle,
    later: (value: T) => {
      waiting.current = { value };
      clearTimeout(timer.current);
      timer.current = setTimeout(settle, SETTLED_MS);
    },
  }));
  useEffect(() => stable.settle, [stable]);
  return stable;
}
