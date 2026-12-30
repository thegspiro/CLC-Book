/** The details of the tags at the cursor: whose each is, and what the index makes of it. */

import { useId } from "react";
import type { Subject } from "../../subjects/types";
import { kindOf } from "../../subjects/words";
import { Button, ButtonLink } from "../../ui/Button";
import { NoteField } from "../NoteField";
import type { Stored } from "../sent";
import { counted } from "../words";
import { SUBHEADING_LENGTH, type TagAttrs } from "./shape";
import type { TagPlace } from "./reading";

/** What a tag is called where only its name fits. */
export const nameOf = (subject: Subject | null) => subject?.name ?? "A person, place, or thing";

export interface TagActions {
  editable: boolean;
  onChange: (id: string, to: Partial<Omit<TagAttrs, "id">>, visit?: number) => Stored;
  onAnother: (tag: TagPlace) => void;
  onRemove: (id: string) => void;
  onGo: (id: string) => void;
}

interface Props extends TagActions {
  tag: TagPlace;
  /** The record that it stands for now. */
  subject: Subject | null;
  /** Whether the records are read, so that one that is not there is not there. */
  isKnown: boolean;
  /** The other tags for the same record in this text, and the number of the footnote of each. */
  others: { tag: TagPlace; note: number | null }[];
  /** The subheadings that the record has elsewhere. */
  subs: string[];
}

/** So many of its other places are listed. */
const MOST = 12;

export function TagPanel(props: Props) {
  const { tag, subject, isKnown, others, subs, editable } = props;
  const { onChange, onAnother, onRemove, onGo } = props;
  const id = useId();
  const more = subs.filter((sub) => sub !== tag.sub);
  return (
    <section className="about-tag" aria-label={`Tag: ${nameOf(subject)}`}>
      <div>
        <h3 className="about-title" dir="auto">
          {nameOf(subject)}
        </h3>
        <p className="quiet" dir="auto">
          {subject === null ? "" : `${kindOf(subject)}. `}
          {`Tagged here: “${tag.excerpt.trim()}”`}
          {tag.blocks > 1 && `, over ${counted(tag.blocks, "paragraph")}`}
        </p>
        {(subject?.published ?? "") !== "" && (
          <p className="quiet">
            Published name: <bdi>{subject?.published}</bdi>
          </p>
        )}
      </div>
      {subject === null && (
        <p className={isKnown ? "note-problem" : "quiet"} role={isKnown ? undefined : "status"}>
          {isKnown
            ? "What this tag stands for is not in your people and places. Choose another, or take the tag off."
            : "Looking up who or what this is"}
        </p>
      )}
      {subject?.removed === true && (
        <p className="note-problem">
          This was removed from your people and places, so the index does not print it. Open it to
          put it back, or choose another.
        </p>
      )}
      <div>
        <label className="tick">
          <input
            type="checkbox"
            checked={!tag.listed}
            aria-disabled={!editable || undefined}
            aria-describedby={`${id}-passing`}
            onChange={(event) => {
              if (editable) onChange(tag.id, { listed: !event.target.checked });
            }}
          />
          Passing mention
        </label>
        <p id={`${id}-passing`} className="quiet source-tick-about">
          The index leaves this place out.
        </p>
      </div>
      <NoteField
        label="Subheading"
        help="What this place is about, in a few words. The index prints it under the name."
        value={tag.sub}
        rows={1}
        limit={SUBHEADING_LENGTH}
        editable={editable}
        onChange={(sub, visit) => onChange(tag.id, { sub }, visit)}
      />
      {editable && more.length > 0 && (
        <div role="group" aria-label="Subheadings used before" className="about-kinds">
          <p aria-hidden="true">Used before</p>
          {more.slice(0, MOST).map((sub) => (
            <button
              key={sub}
              type="button"
              className="tool tool-words tag-sub"
              dir="auto"
              onClick={() => {
                onChange(tag.id, { sub });
              }}
            >
              {sub}
            </button>
          ))}
        </div>
      )}
      {others.length > 0 && (
        <div>
          <h4 className="tag-others">{`${counted(others.length, "other place")} in this chapter`}</h4>
          <ul className="tag-places">
            {others.slice(0, MOST).map(({ tag: { id, before, excerpt, after }, note }) => (
              <li key={id}>
                <button
                  type="button"
                  className="place-marked"
                  dir="auto"
                  onClick={() => {
                    onGo(id);
                  }}
                >
                  <span className="place-words">
                    {note !== null && `Footnote ${note}: `}
                    {before}
                    <b>{excerpt}</b>
                    {after}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {others.length > MOST && <p className="quiet">{`These are the first ${MOST}.`}</p>}
        </div>
      )}
      <div className="note-actions">
        {editable && (
          <>
            <Button
              onClick={() => {
                onAnother(tag);
              }}
            >
              Another person or place
            </Button>
            <Button
              onClick={() => {
                onRemove(tag.id);
              }}
            >
              Take the tag off
            </Button>
          </>
        )}
        {subject !== null && <ButtonLink to={`/people/${subject.id}`}>Open the record</ButtonLink>}
      </div>
    </section>
  );
}
