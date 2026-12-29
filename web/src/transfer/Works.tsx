/** The sources that the file speaks of, each with its footnotes. */

import { useId, useState } from "react";
import { Runs } from "../sources/Runs";
import type { Formatter, Preview } from "../sources/formatter";
import { kinds } from "../sources/kinds";
import { useMe } from "../session";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { confirming, nameOfPiece, nameOfWork, type SeenNote, type SeenWork } from "./book";
import type { Desk } from "./desk";
import { Answered, FormatterFailed, Paged, Printed, typedRuns, type Moves } from "./parts";
import { PickWork } from "./PickWork";
import type { Answer } from "./types";
import { usePrinted } from "./usePrinted";
import { typedFor, WorkForm } from "./WorkForm";
import { footnotes } from "./words";

export function Works({ desk }: { desk: Desk }) {
  const { book } = desk;
  const [showsLeft, setShowsLeft] = useState(false);
  const [shown, setShown] = useState<readonly string[]>([]);
  const by = new Map(book.works.map((one) => [one.key, one]));
  const isLeft = (key: string) => by.get(key)?.isLeft === true;
  const jobOf = ({ id, content }: SeenWork) => {
    const { kind, fields, always_listed } = content;
    return {
      key: `source ${JSON.stringify([kind, fields, always_listed])}`,
      make: (formatter: Formatter) => formatter.preview({ id, kind, fields, always_listed }),
    };
  };
  const printed = usePrinted<Preview>(
    desk.formatter,
    shown.flatMap((key) => {
      const one = by.get(key);
      return one === undefined || one.main !== one.key || one.isSkipped ? [] : [jobOf(one)];
    }),
  );
  if (book.works.length === 0) return <p>No sources were found in the file.</p>;
  return (
    <>
      <div className="import-group-head">
        <p>
          Those marked “Check this one” come first. Something in them was a guess, such as which
          words are the title.
        </p>
        <label className="tick">
          <input
            type="checkbox"
            checked={showsLeft}
            onChange={(event) => {
              setShowsLeft(event.target.checked);
            }}
          />
          Show only those to check
        </label>
      </div>
      <FormatterFailed desk={desk} />
      <Paged
        key={`${showsLeft}`}
        ids={[...by.keys()]}
        isWanted={(key) => !showsLeft || isLeft(key)}
        isLeft={isLeft}
        what={["source", "sources"]}
        none="Nothing is left to check here."
        onShown={setShown}
      >
        {(key, moves) => {
          const seen = by.get(key);
          return (
            seen !== undefined && (
              <One {...{ desk, seen, moves }} preview={printed(jobOf(seen).key)} />
            )
          );
        }}
      </Paged>
    </>
  );
}

function One(props: {
  desk: Desk;
  seen: SeenWork;
  moves: Moves;
  preview: Preview | "failed" | null;
}) {
  const { desk, seen, moves, preview } = props;
  const { key, work, answer, content, isSkipped, isLeft, isInLibrary, notes } = seen;
  const { give, say, book } = desk;
  const { user_key } = useMe();
  const [opens, setOpens] = useState<"form" | "same" | null>(null);
  const name = nameOfWork(seen);
  const which = <span className="sr-only">{`: ${name}`}</span>;
  const main = book.works.find((one) => one.key === seen.main);
  const isAnother = main !== undefined && main.key !== key;
  const confirmed = notes.filter((one) => one.answer?.as === "source");
  const decide = (answers: Answer[], words: string) => {
    if (answers.length > 1)
      give(answers, words, () => {
        moves.to(key);
      });
    else {
      give(answers);
      say(words);
    }
    if (isLeft) moves.on(key);
    else moves.to(key);
  };
  const close = () => {
    setOpens(null);
  };
  let decided: string | null = null;
  if (isAnother) decided = `The same as “${nameOfWork(main)}”`;
  else if (isSkipped) decided = "This source is left out";
  else if (answer !== null && "source_id" in answer) decided = "It is this one of your sources";
  else if (answer !== null) decided = "Checked";
  const isGone = isAnother || isSkipped;
  return (
    <>
      <h3 dir="auto">{name}</h3>
      <p className="import-about">
        {isLeft && (
          <span className="import-check">
            <Icon name="attention" />
            Check this one
          </span>
        )}
        <span className="quiet">
          {[
            kinds[content.kind].label,
            work.origin === "bibliography" ? "from your bibliography" : "from a footnote",
            ...(isInLibrary ? ["in your sources already"] : []),
          ].join(", ")}
        </span>
      </p>
      <dl className="import-compare">
        <div>
          <dt>As you typed it</dt>
          <dd dir="auto">{work.words}</dd>
        </div>
        {!isGone && (
          <div>
            <dt>How it will print in the bibliography</dt>
            <dd dir="auto">
              {preview !== null && preview !== "failed" && preview.left_out ? (
                <span className="quiet">
                  Only in the footnotes. Chicago leaves out of the bibliography what readers cannot
                  look up themselves.
                </span>
              ) : (
                <Printed
                  runs={preview === null || preview === "failed" ? preview : preview.entry}
                />
              )}
            </dd>
          </div>
        )}
      </dl>
      {!isGone && <ItsNotes {...{ desk, seen }} name={name} />}
      {decided !== null && (
        <Answered
          about={name}
          onTakeBack={() => {
            give([{ kind: "work", item: key, value: null }]);
            moves.to(key);
          }}
        >
          {decided}
        </Answered>
      )}
      {!isGone && opens !== "form" && typedFor(user_key, desk.importId).includes(key) && (
        <p className="import-attention">
          You typed changes here that are not saved. Press Change to go on with them.
        </p>
      )}
      {!isGone && (
        <div className="actions">
          {isLeft && (
            <Button
              onClick={() => {
                const { kind, fields } = work;
                decide([{ kind: "work", item: key, value: { kind, fields } }], "Checked.");
              }}
            >
              This is right{which}
            </Button>
          )}
          <Button
            onClick={() => {
              setOpens("form");
            }}
          >
            Change{which}
          </Button>
          <Button
            onClick={() => {
              setOpens("same");
            }}
          >
            The same as another{which}
          </Button>
          <Button
            onClick={() => {
              // A footnote cannot be confirmed for a source that is not there.
              const back = confirmed.map(({ id }): Answer => ({
                kind: "note",
                item: id,
                value: null,
              }));
              decide(
                [...back, { kind: "work", item: key, value: { skip: true } }],
                back.length === 0
                  ? "It is left out."
                  : `It is left out. ${footnotes(back.length)} that you had confirmed for it ${back.length === 1 ? "is" : "are"} as you typed ${back.length === 1 ? "it" : "them"} again.`,
              );
            }}
          >
            Leave it out{which}
          </Button>
        </div>
      )}
      {opens === "form" && (
        <WorkForm
          {...{ desk, seen }}
          onClose={close}
          onDone={(one) => {
            close();
            decide([one], "Saved.");
          }}
        />
      )}
      {opens === "same" && (
        <Dialog title={`Which one is the same as “${name}”?`} onClose={close}>
          <p>Only the one you choose is kept. The footnotes of both go to it.</p>
          <PickWork
            desk={desk}
            without={({ key: other }) => other === key}
            withLibrary={false}
            onCancel={close}
            onPick={({ work: other }) => {
              if (other === null) return;
              close();
              decide(
                [{ kind: "work", item: key, value: { same_as: other.key } }],
                `It is the same as “${nameOfWork(other)}” now.`,
              );
            }}
          />
        </Dialog>
      )}
    </>
  );
}

/** What it says is for screen readers too, so it is one sentence. */
function sentence(notes: readonly SeenNote[]): string {
  if (notes.length === 0) return "No footnote cites it";
  const confirmed = notes.filter(({ answer }) => answer !== null).length;
  if (confirmed === 0) return footnotes(notes.length);
  if (confirmed === notes.length)
    return `${footnotes(notes.length)}, ${notes.length === 1 ? "confirmed" : "all confirmed"}`;
  return `${footnotes(notes.length)}, ${confirmed} confirmed`;
}

function ItsNotes({ desk, seen, name }: { desk: Desk; seen: SeenWork; name: string }) {
  const { notes } = seen;
  const { book, give } = desk;
  const [isOpen, setOpen] = useState(false);
  const id = useId();
  const sure = notes.filter(({ answer, group }) => answer === null && group === "matched");
  const unsure = notes.filter(({ answer, group }) => answer === null && group === "probable");
  if (notes.length === 0) return <p className="quiet">{sentence(notes)}</p>;
  return (
    <div className="import-its">
      <div className="import-its-head">
        <button
          type="button"
          className="below-open"
          aria-expanded={isOpen}
          aria-controls={isOpen ? id : undefined}
          onClick={() => {
            setOpen(!isOpen);
          }}
        >
          {sentence(notes)} <span className="sr-only">{`for ${name}`}</span>
          <Icon name={isOpen ? "down" : "right"} />
        </button>
        {sure.length > 0 && (
          <Button
            onClick={() => {
              give(
                sure.map((one) => confirming(one)),
                `${footnotes(sure.length)} confirmed.`,
              );
              // Its button goes away.
              document.getElementById(`${id}-notes`)?.focus();
            }}
          >
            {sure.length === 1
              ? "This footnote is right"
              : `These ${sure.length} footnotes are right`}
            <span className="sr-only">{`: ${name}`}</span>
          </Button>
        )}
      </div>
      <div id={`${id}-notes`} tabIndex={-1} role="group" aria-label={`Footnotes of ${name}`}>
        {isOpen && (
          <ul id={id} className="import-words">
            {notes.map((one) => (
              <li key={one.id}>
                <span className="import-before" dir="auto">
                  <Runs runs={typedRuns(one.note.content)} />
                </span>
                <span className="quiet">
                  {`Footnote ${one.note.number}, ${nameOfPiece(book, one.note.piece)}. `}
                  {one.answer !== null
                    ? "Confirmed"
                    : one.group === "probable"
                      ? "Probably matched"
                      : "Not confirmed yet"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {unsure.length > 0 && (
        <p className="quiet">
          {`${unsure.length === 1 ? "One of them was" : `${unsure.length} of them were`} not certain. You find ${unsure.length === 1 ? "it" : "them"} under Footnotes, Probably matched.`}
        </p>
      )}
    </div>
  );
}
