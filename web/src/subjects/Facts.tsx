import type { Content } from "./types";
import { kindOf } from "./words";

/** What a record says, for reading. */
export function Facts({ subject }: { subject: Content }) {
  const { name, others, note } = subject;
  return (
    <dl className="source-facts">
      <div>
        <dt>Name</dt>
        <dd dir="auto">{name}</dd>
      </div>
      <div>
        <dt>Kind</dt>
        <dd>{kindOf(subject)}</dd>
      </div>
      {others.length > 0 && (
        <div>
          <dt>Other names</dt>
          {others.map(({ name, points }) => (
            <dd key={name}>
              <bdi>{name}</bdi>
              {points && <span className="quiet"> (with a pointer in the index)</span>}
            </dd>
          ))}
        </div>
      )}
      {note !== "" && (
        <div>
          <dt>Private notes</dt>
          <dd dir="auto">{note}</dd>
        </div>
      )}
    </dl>
  );
}
