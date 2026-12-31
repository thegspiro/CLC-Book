/** The last step, which can be taken at any time, and the way back from it. */

import { useState } from "react";
import { useAction } from "../action";
import { importMessage } from "../messages";
import { Button, ButtonLink } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { titled } from "../writing/tree";
import { counted } from "../writing/words";
import { leftIn, type Book } from "./book";
import type { Import, Stayed } from "./types";
import { footnotes, piecesIn, places } from "./words";

/** What nobody has looked at, and what becomes of it. */
export function openIn(book: Book): string[] {
  const left = leftIn(book);
  const many = (n: number, one: string, more: string) => (n === 1 ? one : more);
  return [
    ...(left.footnotes > 0
      ? [
          `${footnotes(left.footnotes)} ${many(left.footnotes, "is not confirmed. It comes", "are not confirmed. They come")} in just as you typed ${many(left.footnotes, "it, and is", "them, and are")} marked “Not checked yet”.`,
        ]
      : []),
    ...(left.sources > 0
      ? [
          `${counted(left.sources, "source")} still ${many(left.sources, "has", "have")} a guess in ${many(left.sources, "it", "them")}. You can correct ${many(left.sources, "it", "them")} under Sources later.`,
        ]
      : []),
    ...(left.chapters > 0
      ? [
          `${counted(left.chapters, "chapter or page", "chapters or pages")} ${many(left.chapters, "has", "have")} no title, and will be called “Untitled”.`,
        ]
      : []),
    ...(left.places > 0
      ? [
          `${places(left.places)} marked ## ${many(left.places, "gets a Come back mark", "get Come back marks")}.`,
        ]
      : []),
  ];
}

/** Asks before the book is brought in, and says what is still open. */
export function BringIn(props: {
  book: Book;
  /** How many sources have something typed that was not saved. */
  typed: number;
  /** What was not taken out, and is still in the outline. */
  here: readonly Stayed[];
  /** What was not taken out just now, also if it is in the trash. */
  stayed: readonly Stayed[];
  /** `onStep` gets what is being done, if that takes long. */
  onBringIn: (onStep: (words: string) => void) => Promise<void>;
  onTakeOut: () => Promise<void>;
  onClose: () => void;
}) {
  const { book, typed, here, stayed, onBringIn, onTakeOut, onClose } = props;
  const [isOut, setOut] = useState(false);
  const [step, setStep] = useState("");
  const { busy, error, run } = useAction();
  const open = openIn(book);
  const isTooLong = book.found.doubts.some(({ kind }) => kind === "long_note");
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <Dialog title="Bring it in?" onClose={close}>
      <p>
        {`${piecesIn(book.found)} go to the end of your outline. You can take them out again.`.replace(
          /^./,
          (first) => first.toUpperCase(),
        )}
      </p>
      {open.length === 0 ? (
        <p>You have looked at everything.</p>
      ) : (
        <>
          <p>None of this has to be done first:</p>
          <ul className="import-open">
            {open.map((words) => (
              <li key={words}>{words}</li>
            ))}
          </ul>
        </>
      )}
      {typed > 0 && (
        <p className="import-attention">
          {`${counted(typed, "source")} ${typed === 1 ? "has" : "have"} changes that you typed and did not save. Go back to Sources and press Change to save them, or the book comes in without them.`}
        </p>
      )}
      {isOut && <HasStayed stayed={stayed} />}
      {here.length > 0 && (
        <>
          <p className="import-attention">
            These stayed in your outline. They would be in your outline twice, unless you put them
            in the trash there first:
          </p>
          <Names of={here} />
        </>
      )}
      {isTooLong && (
        <p className="import-attention">
          A footnote is too long for the book. See Also found, or this will not work.
        </p>
      )}
      {error !== null && (
        <Notice tone="error">
          <p>
            {error === "offline" || error === "unavailable"
              ? "The server did not answer. Press Bring it in again. If the book is in already, it is not put in twice."
              : importMessage(error)}
          </p>
        </Notice>
      )}
      <p role="status" className="quiet">
        {busy && step}
      </p>
      <div className="actions">
        <Button onClick={close}>Not yet</Button>
        {error === "put_back" && (
          <Button
            onClick={() => {
              void run(async () => {
                await onTakeOut();
                setOut(true);
              });
            }}
          >
            Take it out again
          </Button>
        )}
        <Button
          kind="main"
          data-focus=""
          busy={busy}
          onClick={() => {
            void run(() => onBringIn(setStep));
          }}
        >
          Bring it in
        </Button>
      </div>
    </Dialog>
  );
}

export function IsIn(props: {
  now: Import;
  /** Null as long as it is not known. */
  what: string | null;
  open: number;
  /** How many marks for the index there are. */
  marks: number;
  pictures: number;
  onTakeOut: () => Promise<void>;
  onAnother: () => void;
}) {
  const { now, what, open, marks, pictures, onTakeOut, onAnother } = props;
  const [asks, setAsks] = useState(false);
  const { busy, error, run, clear } = useAction();
  return (
    <div className="column">
      <Title>Your book is in the outline</Title>
      <p className="lead" dir="auto">
        {what === null
          ? `“${now.file_name}” was brought in.`
          : `${what} came in from “${now.file_name}”.`.replace(/^./, (one) => one.toUpperCase())}
      </p>
      {open > 0 && (
        <p>
          {`${footnotes(open)} came in just as you typed ${open === 1 ? "it" : "them"}, marked “Not checked yet”. You can confirm ${open === 1 ? "it" : "them"} in the chapters, whenever you come to ${open === 1 ? "it" : "them"}.`}
        </p>
      )}
      <p>
        Links to pages are kept with their places, and will be put in when chapters can hold them.
      </p>
      <div className="actions">
        <ButtonLink kind="main" to="/outline">
          Open the outline
        </ButtonLink>
      </div>
      {pictures > 0 && (
        <section className="import-part">
          <h2>Pictures</h2>
          <p>
            {`The file has ${counted(pictures, "picture")}. See where each stands, which are sharp enough to print, and whether any still wait to be put in.`}
          </p>
          <div className="actions">
            <ButtonLink to="/photos/from-word">Look at the pictures</ButtonLink>
          </div>
        </section>
      )}
      {marks > 0 && (
        <section className="import-part">
          <h2>Marks for the index</h2>
          <p>
            {`The file has ${counted(marks, "mark")} for the index. You can make people, places, and things of their names, with a tag at each place. The index is made from these tags.`}
          </p>
          <div className="actions">
            <ButtonLink to="/people/index-marks">Look at the marks</ButtonLink>
          </div>
        </section>
      )}
      <section className="import-part">
        <h2>If something is not right</h2>
        <p>
          Taking it out puts these chapters in the trash. Any that somebody has written in since
          stays where it is. What you decided is kept, so you can change it and bring the book in
          again.
        </p>
        <div className="actions">
          <Button
            onClick={() => {
              clear();
              setAsks(true);
            }}
          >
            Take it out again
          </Button>
          <Button onClick={onAnother}>Send another file</Button>
        </div>
      </section>
      {asks && (
        <Dialog
          title="Take it out again?"
          onClose={() => {
            if (!busy) setAsks(false);
          }}
        >
          <p>
            The chapters of this file go to the trash. Any that somebody has written in since stays
            in the outline. The sources stay in your list, and are not added twice.
          </p>
          {error !== null && (
            <Notice tone="error">
              <p>{importMessage(error)}</p>
            </Notice>
          )}
          <div className="actions">
            <Button
              busy={busy}
              onClick={() => {
                void run(onTakeOut);
              }}
            >
              Take it out
            </Button>
            <Button
              kind="main"
              data-focus=""
              onClick={() => {
                if (!busy) setAsks(false);
              }}
            >
              Leave it in
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** What was left when the rest was taken out. */
export function HasStayed({ stayed }: { stayed: readonly Stayed[] }) {
  const names = (inTrash: boolean) => stayed.filter(({ in_trash }) => in_trash === inTrash);
  const [here, trashed] = [names(false), names(true)];
  return (
    <Notice tone="done">
      <p role="status">
        {here.length === 0
          ? "It is out of the outline again. Everything you decided is still here."
          : "The rest is out of the outline again. Somebody has written in these since, so they are still there:"}
      </p>
      <Names of={here} />
      {trashed.length > 0 && (
        <>
          <p>These were in the trash already, and stay there:</p>
          <Names of={trashed} />
        </>
      )}
    </Notice>
  );
}
const Names = ({ of }: { of: readonly Stayed[] }) =>
  of.length === 0 ? null : (
    <ul className="import-open">
      {of.map(({ id, title }) => (
        <li key={id} dir="auto">
          {titled(title)}
        </li>
      ))}
    </ul>
  );
