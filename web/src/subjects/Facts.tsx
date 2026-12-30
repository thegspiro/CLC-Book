import { factLooks, storyLabels } from "./facts";
import { FactSource } from "./FactSource";
import type { Content } from "./types";
import { kindOf, whenWords } from "./words";

/** What a record says, for reading. */
export function Facts({ subject }: { subject: Content }) {
  const { kind, name, published = "", others, note, facts } = subject;
  const { story = "", rows = [] } = facts ?? {};
  return (
    <dl className="source-facts">
      <div>
        <dt>Name</dt>
        <dd dir="auto">{name}</dd>
      </div>
      {published !== "" && (
        <div>
          <dt>Published name</dt>
          <dd dir="auto">{published}</dd>
        </div>
      )}
      <div>
        <dt>Kind</dt>
        <dd>{kindOf(subject)}</dd>
      </div>
      {others.length > 0 && (
        <div>
          <dt>Other names</dt>
          {others.map(({ name, points, published = "" }) => (
            <dd key={name}>
              <bdi>{name}</bdi>
              {published !== "" && (
                <span className="quiet">
                  {" (published as "}
                  <bdi>{published}</bdi>)
                </span>
              )}
              {points && <span className="quiet"> (with a pointer in the index)</span>}
            </dd>
          ))}
        </div>
      )}
      {rows.map((fact) => (
        <div key={fact.id}>
          <dt>{factLooks[fact.kind].label}</dt>
          <dd dir="auto">{[whenWords(fact), fact.words].filter(Boolean).join(", ")}</dd>
          {fact.source_id !== null && (
            <dd>
              <span className="quiet">Source: </span>
              <FactSource id={fact.source_id} />
              {fact.pages !== "" && <span className="quiet">, {fact.pages}</span>}
            </dd>
          )}
        </div>
      ))}
      {story !== "" && (
        <div>
          <dt>{storyLabels[kind]}</dt>
          <dd dir="auto">{story}</dd>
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
