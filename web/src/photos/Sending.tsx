/** Adding photos, and those that are on their way: one line that opens to a list. */

import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useAction } from "../action";
import { photoMessage, uploadMessage } from "../messages";
import { isEnded } from "../session";
import { ChooseFile } from "../transfer/Send";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { count, counted } from "../writing/words";
import { filesIn, hasFiles } from "./dropped";
import { usePhotos, useSendingNow } from "./PhotosProvider";
import { isFinal, type SentPhoto } from "./incoming";

/** Named one by one, or an iPhone would make a JPEG of what it has as HEIC. */
export const ACCEPT = "image/*,image/heic,image/heif,.heic,.heif,.tif,.tiff,.avif,.webp";
/** So many of those that only wait are listed. */
const MOST = 20;

export function AddPhotos({ kind = "plain" }: { kind?: "main" | "plain" }) {
  const { sending } = usePhotos(false);
  return (
    <ChooseFile {...{ kind, accept: ACCEPT }} onFiles={sending.add}>
      Add photos
    </ChooseFile>
  );
}

/** Files can be let go of anywhere over the page, for as long as this is there. */
export function DropPhotos() {
  const { sending } = usePhotos(false);
  const [isOver, setIsOver] = useState(false);
  useEffect(() => {
    const over = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault(); // or the browser would open the file in place of the page
      setIsOver(true);
    };
    const leave = (event: DragEvent) => {
      // Told at every element that is left. Only outside the window there is no other one.
      if (event.relatedTarget === null) setIsOver(false);
    };
    const drop = (event: DragEvent) => {
      setIsOver(false);
      if (!hasFiles(event) || event.dataTransfer === null) return;
      event.preventDefault();
      void filesIn(event.dataTransfer).then((files) => {
        if (files.length > 0) sending.add(files);
      });
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [sending]);
  if (!isOver) return null;
  return (
    <div className="photo-drop">
      <p>Let go to add these photos</p>
    </div>
  );
}

const waitsFor = (code: string | null) =>
  code !== null && isEnded(code)
    ? "They go on when you have signed in again."
    : `Waiting for the ${code === "offline" ? "connection" : "server"}. They go on by themselves.`;

export function Sending() {
  const { sending } = usePhotos(false);
  const { files, total, added } = useSendingNow();
  const [open, setOpen] = useState(false);
  if (total === 0) return null;
  const its = (...states: SentPhoto["is"][]) => files.filter(({ is }) => states.includes(is));
  const there = its("there", "removed");
  const wrong = its("wrong");
  const [moving, waiting] = [its("sending", "held"), its("waits")];
  const left = moving.length + waiting.length;
  const held = moving.find(({ is }) => is === "held");
  const done = [
    added > 0 && `${counted(added, "photo")} ${added === 1 ? "was" : "were"} added.`,
    there.length > 0 &&
      `${count(there.length)} ${there.length === 1 ? "was" : "were"} here already.`,
    wrong.length > 0 && `${count(wrong.length)} could not be added.`,
  ].filter(Boolean);
  const canTryAgain = wrong.some(({ error }) => !isFinal(error));
  return (
    <section className="photo-sending" aria-label="Photos on their way">
      <div className="photo-sending-line">
        {left > 0 && (
          <progress aria-label="Photos that have arrived" max={total} value={total - left} />
        )}
        <p>
          {left > 0 && (
            <span>
              {`Adding photos: ${count(total - left)} of ${count(total)} are here. `}
              <span className="quiet">
                {held === undefined ? "Keep this window open." : waitsFor(held.error)}
              </span>
            </span>
          )}
          {/* Said aloud only at the end, and not at every photo. */}
          <span role="status">{left === 0 && done.join(" ")}</span>
        </p>
        {files.length > 0 && (
          <button
            type="button"
            className="below-open"
            aria-expanded={open}
            onClick={() => {
              setOpen(!open);
            }}
          >
            {open ? "Hide the list" : "Show the list"}
            <Icon name={open ? "down" : "right"} />
          </button>
        )}
        {canTryAgain && <Button onClick={sending.tryAgain}>Try again</Button>}
        {left > 0 ? (
          <Button onClick={sending.stopAll}>Stop</Button>
        ) : (
          <Button onClick={sending.close}>Close</Button>
        )}
      </div>
      {open && files.length > 0 && (
        <ul>
          {[...wrong, ...there, ...moving, ...waiting.slice(0, MOST)].map((one) => (
            <OnItsWay key={one.key} one={one} />
          ))}
          {waiting.length > MOST && (
            <li className="quiet">{`and ${count(waiting.length - MOST)} more that wait`}</li>
          )}
        </ul>
      )}
    </section>
  );
}

/** Codes of a photo that is made, and not of a file that is sent. */
const messageOf = (code: string) =>
  code.startsWith("photo_") ? photoMessage(code) : uploadMessage(code);

function OnItsWay({ one }: { one: SentPhoto }) {
  const { key, name, is, percent, error, photo } = one;
  const { sending, putBack } = usePhotos(false);
  const { busy, error: failed, run } = useAction();
  const words = {
    waits: "Waits",
    sending: percent === 100 ? "Almost there" : `${percent} percent`,
    held: "Waits",
    wrong: error === null ? "" : messageOf(error),
    there: "This one was in the library already. Nothing that is written about it was changed.",
    removed: "This one was in the library, and was removed.",
  }[is];
  return (
    <li>
      <span className="photo-sending-name" dir="auto">
        {name}
      </span>
      <span className="quiet">{failed === null ? words : photoMessage(failed)}</span>
      {photo !== null && (
        <Link className="link link-tall" to={`/photos/${photo}`}>
          Open it
        </Link>
      )}
      {is === "removed" && photo !== null && (
        <button
          type="button"
          className="link-button"
          aria-disabled={busy || undefined}
          onClick={() =>
            void run(async () => {
              await putBack(photo);
              sending.stop(key);
            })
          }
        >
          Put back <span className="sr-only">{name}</span>
        </button>
      )}
      {is !== "removed" && is !== "there" && (
        <button
          type="button"
          className="link-button"
          onClick={() => {
            sending.stop(key);
          }}
        >
          Leave out <span className="sr-only">{name}</span>
        </button>
      )}
    </li>
  );
}
