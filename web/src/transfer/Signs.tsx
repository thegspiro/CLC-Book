/** The places marked ##. Each becomes a Come back mark, unless it is left out here. */

import { Button } from "../ui/Button";
import { nameOfPiece } from "./book";
import type { Desk } from "./desk";
import { Answered, Paged } from "./parts";
import type { Answer } from "./types";
import { places } from "./words";

const answer = (item: string, keep: boolean | null): Answer => ({
  ...{ kind: "sign", item },
  value: keep === null ? null : { keep },
});

export function Signs({ desk }: { desk: Desk }) {
  const { book, give, say } = desk;
  const by = new Map(book.signs.map((one) => [one.id, one]));
  return (
    <Paged
      ids={[...by.keys()]}
      isWanted={() => true}
      isLeft={(id) => by.get(id)?.keep === null}
      what={["place", "places"]}
      none="No place is marked ##."
      all={{
        may: () => true,
        label: (count) => `Come back to all ${count} on this page`,
        give: (ids, onUndo) => {
          give(
            ids.map((id) => answer(id, true)),
            `${places(ids.length)} will have a Come back mark.`,
            onUndo,
          );
        },
      }}
    >
      {(id, moves) => {
        const one = by.get(id);
        if (one === undefined) return null;
        const { sign, piece, keep } = one;
        const name = nameOfPiece(book, piece.index);
        const about = `${sign.was} in ${name}`;
        const decide = (keep: boolean) => {
          give([answer(id, keep)]);
          say(keep ? "It becomes a Come back mark." : "The mark is left out.");
          moves.on(id);
        };
        return (
          <>
            <p className="quiet" dir="auto">
              {name}
            </p>
            <p className="import-before" dir="auto">
              {sign.before !== "" && `${sign.before} `}
              <mark>{sign.was}</mark>
            </p>
            {keep === null ? (
              <div className="actions">
                <Button
                  onClick={() => {
                    decide(true);
                  }}
                >
                  Come back to it <span className="sr-only">{about}</span>
                </Button>
                <Button
                  onClick={() => {
                    decide(false);
                  }}
                >
                  Leave the mark out <span className="sr-only">{about}</span>
                </Button>
              </div>
            ) : (
              <Answered
                about={about}
                onTakeBack={() => {
                  give([answer(id, null)]);
                  moves.to(id);
                }}
              >
                {keep ? "It becomes a Come back mark" : "The mark is left out"}
              </Answered>
            )}
          </>
        );
      }}
    </Paged>
  );
}
