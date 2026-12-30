/** The places of one chapter that name somebody or something, each with a yes and a no. */

import { Link } from "react-router";
import { linkToText } from "../find/links";
import type { Subject } from "../subjects/types";
import { kindOf } from "../subjects/words";
import { Button } from "../ui/Button";
import { numbered } from "../writing/tree";
import { counted } from "../writing/words";
import type { Answer, Mention, PieceMentions, Spot } from "./types";

const shelves: Partial<Record<PieceMentions["place"], string>> = {
  loose: "Loose piece",
  aside: "Set aside",
};

const whereOf = ({ where, heading }: Mention): string =>
  where === "title"
    ? "In the title of a section"
    : [heading ?? "", where === "footnote" ? "In a footnote" : ""].filter(Boolean).join(" · ");

interface Props {
  spots: Spot[];
  /** Of all in this piece that wait for an answer. */
  count: number;
  /** The one record that they are looked through for, if it is only one. */
  about: number | null;
  /** Whether these are the ones that were said no to. */
  refused: boolean;
  subjectOf: (id: number) => Subject | null;
  onAnswer: (answer: Answer) => void;
  onOpen: (id: string) => void;
}

export function Places({ spots, count, ...rest }: Props) {
  const piece = spots[0]?.piece;
  if (piece === undefined) return null;
  const id = `mentions-${piece.id}`;
  const shelf = shelves[piece.place];
  return (
    <section className="find-piece" aria-labelledby={id}>
      <div className="find-piece-head">
        <h2 id={id} dir="auto">
          {numbered({ title: piece.title, number: piece.chapter })}
        </h2>
        <span className="quiet">
          {shelf !== undefined && `${shelf}, `}
          {counted(count, "place")}
        </span>
      </div>
      <ul>
        {spots.map((spot) => (
          <Place key={spot.id} {...{ spot, ...rest }} />
        ))}
      </ul>
    </section>
  );
}

function Place(props: { spot: Spot } & Omit<Props, "spots" | "count">) {
  const { spot, about, refused, subjectOf, onAnswer, onOpen } = props;
  const { mention, piece } = spot;
  const where = whereOf(mention);
  const row = `mention-${spot.id}`;
  const nameOf = (id: number) => subjectOf(id)?.name ?? "Somebody new in the list";
  const { subject_ids } = mention;
  // On the page for one record the others are only named.
  const [asked, others] =
    about === null
      ? [subject_ids, []]
      : [[about], subject_ids.filter((subject_id) => subject_id !== about)];
  const isOne = asked.length === 1;
  return (
    <li className="find-place mention">
      <Link
        id={row}
        data-place={spot.id}
        {...linkToText(piece.id, mention)}
        onClick={() => {
          onOpen(spot.id);
        }}
      >
        <span dir="auto" className="find-words">
          {mention.before}
          <mark>{mention.words}</mark>
          {mention.after}
        </span>
        {where !== "" && (
          <span dir="auto" className="quiet">
            {where}
          </span>
        )}
      </Link>
      <div className="mention-answers" role="group" aria-label={`“${mention.words}”`}>
        {!isOne && !refused && <p>Who or what is it?</p>}
        <ul>
          {asked.map((subject_id, index) => {
            const subject = subjectOf(subject_id);
            return (
              <li key={subject_id}>
                <span dir="auto">
                  <b>{nameOf(subject_id)}</b>
                  {subject !== null && <span className="quiet"> {kindOf(subject)}</span>}
                </span>
                <div className="actions">
                  {!refused && (
                    <Button
                      aria-describedby={row}
                      data-answer={index === 0 ? spot.id : undefined}
                      onClick={() => {
                        onAnswer({ say: "yes", spot, subject_id });
                      }}
                    >
                      Yes<span className="sr-only">, it is {nameOf(subject_id)}</span>
                    </Button>
                  )}
                  {isOne && <No {...{ spot, refused, row, asked, onAnswer }} />}
                </div>
              </li>
            );
          })}
        </ul>
        {!isOne && <No {...{ spot, refused, row, asked, onAnswer }} />}
        {others.length > 0 && !refused && (
          <p className="quiet" dir="auto">
            It could also be {others.map((id) => `“${nameOf(id)}”`).join(" or ")}.
          </p>
        )}
      </div>
    </li>
  );
}

function No(props: {
  spot: Spot;
  refused: boolean;
  row: string;
  asked: number[];
  onAnswer: (answer: Answer) => void;
}) {
  const { spot, refused, row, asked, onAnswer } = props;
  return (
    <Button
      aria-describedby={row}
      data-answer={refused ? spot.id : undefined}
      onClick={() => {
        onAnswer({ say: refused ? "again" : "no", spot, subject_ids: asked });
      }}
    >
      {refused ? "Ask me again" : asked.length === 1 ? "No" : "No, none of these"}
    </Button>
  );
}
