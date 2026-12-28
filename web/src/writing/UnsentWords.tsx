/** What became of words that could not be sent, on the outline and on the writing page. */

import { useState, type ReactNode } from "react";
import { messageFor } from "../messages";
import { useMe } from "../session";
import { Button, ButtonLink } from "../ui/Button";
import { Float } from "../ui/Float";
import { Notice } from "../ui/Notice";
import * as changes from "./changes";
import { copyWords } from "./copyWords";
import type { Offer } from "./desks";
import { useOutline } from "./outline";
import { may } from "./places";
import { firstNew, titled } from "./tree";
import { useDesks, useNews } from "./useDesks";

/** "2:05 PM", or with the day if that was another one. */
export function whenOf(at: number, now = Date.now()): string {
  const isToday = new Date(at).toDateString() === new Date(now).toDateString();
  return new Intl.DateTimeFormat("en-US", {
    ...(isToday ? {} : { month: "long", day: "numeric" }),
    ...{ hour: "numeric", minute: "2-digit" },
  }).format(at);
}

const quoted = (title: string) => `“${titled(title)}”`;

/** Quietly, above the text or the outline: what is still on its way, or waits for another window. */
export function WaitingWords() {
  const { waiting } = useNews();
  if (waiting.length === 0) return null;
  const names = [...new Set(waiting.map(({ title }) => quoted(title)))].join(", ");
  const held = waiting.every((one) => one.held);
  return (
    <Notice tone="info">
      <p>
        {`Words you wrote on this device in ${names} have not been sent yet. `}
        {held
          ? "They wait because it is open in another place. Close it there, or open it here and choose Continue here."
          : "They are kept here, and are sent as soon as the server can be reached."}
      </p>
    </Notice>
  );
}

const refusedText = new Set(["bad_text", "too_large"]);

function wordsFor({ why, title, version, at }: Offer): string {
  const what = `What you wrote in ${quoted(title)} until ${whenOf(at)}`;
  const kept = "It is kept with the earlier versions.";
  if (version !== null) {
    if (why === "in_trash")
      return `${what} could not be saved in it, because it was deleted in another place. ${kept}`;
    if (why === "moved_elsewhere")
      return `${what} was not saved in it, because it was opened in another place. ${kept}`;
    return `${what} could not be saved in it, because the text was changed in another place. ${kept}`;
  }
  const here = "The words are kept only on this device.";
  if (why === "not_found") return `${what} was not saved, because it is no longer there. ${here}`;
  if (refusedText.has(why)) return `${what} is not saved. ${messageFor(why)} ${here}`;
  return `${what} was not accepted by the server. ${here} Reload the page to try again.`;
}

/** What can be done with such words: copy them, or make them a piece of their own. */
export function OfferButtons(props: {
  offer: Offer;
  onMade: (id: number) => void;
  children?: ReactNode;
}) {
  const { offer, onMade, children } = props;
  const desks = useDesks();
  const { change } = useOutline();
  const { role } = useMe();
  const [copied, setCopied] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { version, why, piece, text } = offer;
  const title = offer.title.trim() === "" ? "Unsent words" : offer.title;

  const make = async () => {
    setBusy(true);
    const added =
      version === null
        ? changes.addPiece({ kind: "page", place: "loose" }, title)
        : changes.looseFrom(version.id, title);
    const outcome = await change(added);
    const id = outcome === null ? NaN : Number(firstNew(outcome.before, outcome.after));
    try {
      if (Number.isInteger(id)) {
        if (version === null) await desks.putInto(offer, id);
        desks.withdraw(offer);
        onMade(id);
      }
    } catch {
      setFailed(true); // it stays offered
    }
    setBusy(false);
  };
  return (
    <>
      <div className="actions">
        <Button
          onClick={() => {
            void copyWords(text).then(setCopied);
          }}
        >
          Copy the words
        </Button>
        {may(role, "arrange the book") && !refusedText.has(why) && (
          <Button busy={busy} onClick={() => void make()}>
            Make a loose piece
          </Button>
        )}
        {refusedText.has(why) && <ButtonLink to={`/write/${piece}`}>Open it</ButtonLink>}
        {children}
      </div>
      <p role="status">
        {failed
          ? "The loose piece was made, but the words could not be put in it yet. Try again."
          : copied === null
            ? ""
            : copied
              ? "Copied. You can paste them anywhere."
              : "The browser did not allow copying."}
      </p>
    </>
  );
}

/** Over the page, the newest first, one at a time. `float` is null if there is nothing to say. */
export function useOffered(): { float: ReactNode; onMade: (id: number) => void } {
  const [made, setMade] = useState<number | null>(null);
  return { float: useFloat(made, setMade), onMade: setMade };
}

function useFloat(made: number | null, setMade: (id: number | null) => void): ReactNode {
  const desks = useDesks();
  const { offers } = useNews();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const offer = offers.filter(({ key }) => !hidden.has(key)).at(-1);
  if (made !== null)
    return (
      <Float error={null} news="The words are a loose piece now.">
        <div className="actions">
          <ButtonLink to={`/write/${made}`}>Open it</ButtonLink>
          <Button
            onClick={() => {
              setMade(null);
            }}
          >
            Close
          </Button>
        </div>
      </Float>
    );
  if (offer === undefined) return null;
  return (
    <Float key={offer.key} error={wordsFor(offer)} news={null}>
      <OfferButtons offer={offer} onMade={setMade}>
        <Button
          onClick={() => {
            // What only this browser has is offered again the next time.
            if (offer.version === null) setHidden(new Set([...hidden, offer.key]));
            else desks.withdraw(offer);
          }}
        >
          Close
        </Button>
      </OfferButtons>
    </Float>
  );
}
