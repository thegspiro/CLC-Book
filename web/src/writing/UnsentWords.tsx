/** What became of words that could not be sent, on the outline and on the writing page. */

import { useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { useMe } from "../session";
import { Button, ButtonLink } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Float } from "../ui/Float";
import { Notice } from "../ui/Notice";
import * as changes from "./changes";
import { copyWords, plainWords } from "./copyWords";
import type { Offer } from "./desks";
import { useOutline } from "./outline";
import { may } from "./places";
import { findPiece, titled } from "./tree";
import { useDesks, useNews } from "./useDesks";
import { versionsPath } from "./versions";

/** "2:05 PM", or with the day if that was another one. */
export function whenOf(at: number, now = Date.now()): string {
  const isToday = new Date(at).toDateString() === new Date(now).toDateString();
  return new Intl.DateTimeFormat("en-US", {
    ...(isToday ? {} : { month: "long", day: "numeric" }),
    ...{ hour: "numeric", minute: "2-digit" },
  }).format(at);
}

const quoted = (title: string) => `“${titled(title)}”`;

/** The first three, and how many more there are. */
export function namesOf(titles: string[]): string {
  const names = [...new Set(titles)].map(quoted);
  const more = names.length - 3;
  if (more > 0) return `${names.slice(0, 3).join(", ")}, and ${more} more`;
  return names.join(", ");
}

/**
 * Quietly, above the text or the outline: what is still on its way, or waits for another window,
 * and that there may be more.
 */
export function WaitingWords() {
  const { waiting, isUnread } = useNews();
  const names = namesOf(waiting.map(({ title }) => title));
  const held = waiting.every((one) => one.held);
  const kept = waiting.every((one) => one.kept);
  return (
    <>
      {waiting.length > 0 && (
        <Notice tone="info">
          <p>
            {`Words you wrote on this device in ${names} have not been sent yet. `}
            {held
              ? "They wait because it is open in another place. Close it there, or open it here and choose Continue here."
              : kept
                ? "They are kept here, and are sent as soon as the server can be reached."
                : "This browser could not keep them, so keep this window open until they are sent."}
          </p>
        </Notice>
      )}
      {isUnread && (
        <Notice tone="info">
          <p>
            Unsent words from an earlier visit could not be looked for, because this browser does
            not give its storage. If there are any, they come up here as soon as it does.
          </p>
        </Notice>
      )}
    </>
  );
}

const refusedText = new Map([
  ["bad_text", "The server could not accept something in it."],
  ["too_large", "It is too much to send at once."],
]);

/** `into` is the title of the piece that it went into, if that is known. */
export function wordsFor({ why, title, version, at, kept }: Offer, into: string | null): string {
  const what = `What you wrote in ${quoted(title)} until ${whenOf(at)}`;
  if (version !== null) {
    const not: Record<string, string> = {
      in_trash: "could not be saved in it, because it was deleted in another place",
      moved_elsewhere: "was not saved in it, because it was opened in another place",
      found_late: "was found only after you had opened it again, so it is not in the text",
      not_found:
        into === null
          ? "could not be saved in it, because it is part of another chapter now"
          : `could not be saved in it, because it was combined with ${quoted(into)} in another place`,
    };
    const changed = "could not be saved in it, because the text was changed in another place";
    return `${what} ${not[why] ?? changed}. It is kept with the earlier versions.`;
  }
  const here = kept
    ? "The words are kept only on this device."
    : "This browser could not keep the words, so they are only in this window. Keep it open until you have put them somewhere else.";
  if (why === "not_found") return `${what} was not saved, because it is no longer there. ${here}`;
  const refused = refusedText.get(why);
  if (refused !== undefined) return `${what} is not saved. ${refused} ${here}`;
  const again = kept ? " Reload the page to try again." : "";
  return `${what} was not accepted by the server. ${here}${again}`;
}

/** Asks before words are thrown away that nobody else has. */
function DiscardQuestion(props: { offer: Offer; onDiscard: () => void; onClose: () => void }) {
  const { offer, onDiscard, onClose } = props;
  const words = plainWords(offer.text).split(/\s+/).filter(Boolean);
  const count = words.length === 1 ? "is 1 word" : `are ${words.length} words`;
  return (
    <Dialog title="Discard these words?" onClose={onClose}>
      <p>
        {`They begin with “${words.slice(0, 10).join(" ")}${words.length > 10 ? "…" : ""}”, and ${count} in all. They are nowhere else, so they cannot be brought back.`}
      </p>
      <div className="actions">
        <Button onClick={onDiscard}>Discard them</Button>
        <Button kind="main" data-focus="" onClick={onClose}>
          Keep them
        </Button>
      </div>
    </Dialog>
  );
}

/** Beside the button that copies words that are nowhere else. */
export const NotCopied = () => <p className="quiet">Planning notes and marks are not copied.</p>;

/** What can be done with such words: copy them, or make them a piece of their own. */
export function OfferButtons(props: {
  offer: Offer;
  onMade: (id: number) => void;
  children?: ReactNode;
}) {
  const { offer, onMade, children } = props;
  const desks = useDesks();
  const { change } = useOutline();
  const { role, user_key } = useMe();
  const [copied, setCopied] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [isUnsure, setIsUnsure] = useState(false);
  const [asks, setAsks] = useState(false);
  const { pathname } = useLocation();
  const { version, why, piece, text } = offer;
  const title = offer.title.trim() === "" ? "Unsent words" : offer.title;

  const make = async () => {
    setBusy(true);
    setFailed(false);
    setIsUnsure(false);
    // One that was made before, and that the words did not reach, is used now.
    const id = offer.loose ?? (await makePiece());
    try {
      if (id !== null) {
        if (version === null) await desks.putInto(offer, id);
        else desks.withdraw(offer);
        onMade(id);
      }
    } catch {
      setFailed(true); // it stays offered
    }
    setBusy(false);
  };
  /** Null if it was not made, or if nobody can say which piece it is. */
  const makePiece = async (): Promise<number | null> => {
    const added =
      version === null
        ? changes.addPiece({ kind: "page", place: "loose" }, title)
        : changes.looseFrom(version.id, title);
    const outcome = await change(added);
    if (outcome === null) return null;
    // The words must not go into a piece that someone else has just added.
    if (typeof outcome.made === "string") return Number(outcome.made);
    setIsUnsure(true);
    return null;
  };
  return (
    <>
      <div className="actions">
        <Button
          onClick={() => {
            void copyWords(text, user_key).then(setCopied);
          }}
        >
          Copy the words
        </Button>
        {may(role, "arrange the book") && !refusedText.has(why) && (
          <Button busy={busy} onClick={() => void make()}>
            Make a loose piece
          </Button>
        )}
        {refusedText.has(why) && pathname !== `/write/${piece}` && (
          <ButtonLink to={`/write/${piece}`}>Open it</ButtonLink>
        )}
        {version !== null && (
          <ButtonLink to={versionsPath(version.into ?? piece, version.id, "now")}>
            See them in earlier versions
          </ButtonLink>
        )}
        {version?.into !== undefined && pathname !== `/write/${version.into}` && (
          <ButtonLink to={`/write/${version.into}`}>Open where it is now</ButtonLink>
        )}
        {version === null && (
          <Button
            onClick={() => {
              setAsks(true);
            }}
          >
            Discard
          </Button>
        )}
        {children}
      </div>
      {version === null && <NotCopied />}
      <p role="status">
        {isUnsure
          ? "The connection was lost, so it is not certain which loose piece was made. The words are still here. Look in the outline, or try again."
          : failed
            ? "The loose piece was made, but the words could not be put in it yet. Try again."
            : copied === null
              ? ""
              : copied
                ? "Copied. You can paste them anywhere."
                : "The browser did not allow copying."}
      </p>
      {asks && (
        <DiscardQuestion
          offer={offer}
          onDiscard={() => {
            desks.discard(offer);
          }}
          onClose={() => {
            setAsks(false);
          }}
        />
      )}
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
  const { outline } = useOutline();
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
  const { into } = offer.version ?? {};
  const now = into === undefined || outline === null ? null : findPiece(outline, into);
  return (
    <Float key={offer.key} error={wordsFor(offer, now?.entry.title ?? null)} news={null}>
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
