import type { Subject } from "../subjects/types";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { counted } from "../writing/words";
import type { Spot } from "./types";
import { placesIn } from "./words";

/** Asks once more before many places are tagged at once. */
export function YesToAll(props: {
  spots: Spot[];
  words: string;
  subject: Subject;
  subjectOf: (id: number) => Subject | null;
  onYes: () => void;
  onClose: () => void;
}) {
  const { spots, words, subject, subjectOf, onYes, onClose } = props;
  const ids = new Set(spots.flatMap(({ mention }) => mention.subject_ids));
  ids.delete(subject.id);
  const others = [...ids].flatMap((id) => {
    const name = subjectOf(id)?.name;
    return name === undefined ? [] : [`“${name}”`];
  });
  const places = counted(spots.length, "place");
  return (
    <Dialog calm title={`Tag all ${places}?`} onClose={onClose}>
      <p dir="auto">
        Each “{words}” that is shown gets a tag for “{subject.name}”. These are {placesIn(spots)}.
        No word of the text changes, and one Undo takes all of these tags off again.
      </p>
      {others.length > 0 && (
        <p dir="auto">
          Some of them could also be {others.join(" or ")}. Look at those first, and say no where it
          is not “{subject.name}”.
        </p>
      )}
      <div className="actions">
        <Button onClick={onClose}>Cancel</Button>
        <Button kind="main" onClick={onYes}>
          Tag {places}
        </Button>
      </div>
    </Dialog>
  );
}
