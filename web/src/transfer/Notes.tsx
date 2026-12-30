/** The footnotes, in four groups, for a person to confirm. */

import { useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { Runs } from "../sources/Runs";
import { Button } from "../ui/Button";
import { count } from "../writing/words";
import {
  afterSource,
  canConfirm,
  chapterPlan,
  confirming,
  isAfterTooLong,
  keepingWords,
  nameOfPiece,
  nameOfWork,
  spelledAs,
  type SeenNote,
} from "./book";
import { ChooseSource } from "./ChooseSource";
import type { Desk } from "./desk";
import {
  Answered,
  FormatterFailed,
  Paged,
  Printed,
  Suggested,
  typedRuns,
  type Moves,
} from "./parts";
import type { Answer, Group } from "./types";
import { usePrinted } from "./usePrinted";
import { footnotes, groups } from "./words";
import type { Run } from "../sources/formatter";

const order = Object.keys(groups) as Group[];
/** What can be right for all of a page: no words of these would be lost. */
const inOneGo: readonly Group[] = ["matched", "own_words"];

export function Notes({ desk }: { desk: Desk }) {
  const { book } = desk;
  const [search, setSearch] = useSearchParams();
  const [showsAll, setShowsAll] = useState(false);
  const left = (group: Group) =>
    book.notes.filter((one) => one.group === group && one.answer === null).length;
  const asked = search.get("group");
  const [first] = useState(() => order.find((group) => left(group) > 0) ?? "matched");
  const group = order.find((one) => one === asked) ?? first;
  /** Words that are to stand after the source, for those that nobody has confirmed yet. */
  const [after, setAfter] = useState<ReadonlyMap<string, string>>(new Map());
  const next = order.slice(order.indexOf(group) + 1).find((one) => left(one) > 0);
  const go = (to: Group) => {
    setSearch({ group: to }, { replace: true });
  };
  if (book.notes.length === 0) return <p>No footnotes were found in the file.</p>;
  return (
    <>
      <div role="group" aria-label="Groups of footnotes" className="import-groups">
        {order.map((one) => (
          <button
            key={one}
            type="button"
            aria-pressed={one === group}
            onClick={() => {
              go(one);
            }}
          >
            <span>{groups[one].name}</span>
            <span className="quiet">
              {left(one) === 0 ? "None left" : `${count(left(one))} left`}
            </span>
          </button>
        ))}
      </div>
      <div className="import-group-head">
        <p>{groups[group].about}</p>
        <label className="tick">
          <input
            type="checkbox"
            checked={showsAll}
            onChange={(event) => {
              setShowsAll(event.target.checked);
            }}
          />
          Show those I have confirmed too
        </label>
      </div>
      <FormatterFailed desk={desk} />
      <List
        key={`${group} ${showsAll}`}
        {...{ desk, group, showsAll, after }}
        onAfter={(id, words) => {
          setAfter((now) => new Map([...now, [id, words]]));
        }}
        end={
          next !== undefined && (
            <Button
              onClick={() => {
                go(next);
                document.documentElement.scrollTop = 0;
              }}
            >
              {`Go on with “${groups[next].name}”`}
            </Button>
          )
        }
      />
    </>
  );
}

function List(props: {
  desk: Desk;
  group: Group;
  showsAll: boolean;
  after: ReadonlyMap<string, string>;
  onAfter: (id: string, words: string) => void;
  end: ReactNode;
}) {
  const { desk, group, showsAll, after, onAfter, end } = props;
  const { book, give } = desk;
  const by = new Map(book.notes.filter((one) => one.group === group).map((one) => [one.id, one]));
  const isLeft = (id: string) => by.get(id)?.answer === null;
  const [shown, setShown] = useState<readonly string[]>([]);
  const chapters = [...new Set(shown.flatMap((id) => by.get(id)?.note.piece ?? []))];
  const plans = new Map(
    chapters.map((piece) => {
      const plan = chapterPlan(book, piece, after);
      const key = JSON.stringify(plan);
      const make = () => plan;
      return [piece, { key, make }];
    }),
  );
  const printed = usePrinted(
    desk.formatter,
    [...plans.values()].map(({ key, make }) => ({
      key,
      make: (formatter) => {
        const { notes, sources } = make();
        const made = formatter.chapter(notes, sources);
        return new Map(made.map(({ id, runs }) => [id, runs]));
      },
    })),
  );
  const runsOf = ({ id, note }: SeenNote): readonly Run[] | "failed" | null => {
    const all = printed(plans.get(note.piece)?.key ?? "");
    return all instanceof Map ? (all.get(id) ?? null) : all;
  };
  return (
    <Paged
      ids={[...by.keys()]}
      isWanted={(id) => showsAll || isLeft(id)}
      isLeft={isLeft}
      what={showsAll ? ["footnote", "footnotes"] : ["footnote to check", "footnotes to check"]}
      none="Nothing is left to check here."
      onShown={setShown}
      end={end}
      {...(inOneGo.includes(group) && {
        all: {
          may: (id: string) => {
            const seen = by.get(id);
            return seen !== undefined && (group === "own_words" || canConfirm(seen));
          },
          label: (count: number) => `All ${count} on this page are right`,
          give: (ids: readonly string[], onUndo: () => void) => {
            const answers = ids.flatMap((id) => by.get(id) ?? []).map((seen) => confirming(seen));
            give(answers, `${footnotes(ids.length)} confirmed.`, onUndo);
          },
        },
      })}
    >
      {(id, moves) => {
        const seen = by.get(id);
        return (
          seen !== undefined && (
            <One
              {...{ desk, seen, moves }}
              after={after.get(id) ?? ""}
              onAfter={onAfter}
              runs={runsOf(seen)}
            />
          )
        );
      }}
    </Paged>
  );
}

function One(props: {
  desk: Desk;
  seen: SeenNote;
  moves: Moves;
  /** Words that are to stand after the source. */
  after: string;
  onAfter: (id: string, words: string) => void;
  runs: readonly Run[] | "failed" | null;
}) {
  const { desk, seen, moves, after, onAfter, runs } = props;
  const { id, note, group, answer, work, left_over } = seen;
  const { give, say, book } = desk;
  const [isChoosing, setChoosing] = useState(false);
  const name = `footnote ${note.number} in ${nameOfPiece(book, note.piece)}`;
  const which = <span className="sr-only">{`: ${name}`}</span>;
  const decide = (answers: Answer[]) => {
    if (answers.length > 1)
      give(answers, "The source is chosen, also for the footnotes that go with it.", () => {
        moves.to(id);
      });
    else {
      give(answers);
      say("Confirmed.");
    }
    moves.on(id);
  };
  const isRight = canConfirm(seen);
  const isSource = answer === null ? isRight : answer.as === "source";
  const isLost = answer === null && isRight && left_over !== "" && after === "";
  const own = afterSource(left_over);
  const spelled = work === null ? null : spelledAs(left_over, work);
  return (
    <>
      <h3 dir="auto">
        {`Footnote ${note.number}`} <span className="quiet">{nameOfPiece(book, note.piece)}</span>
      </h3>
      {note.before !== "" && (
        <p className="import-before" dir="auto">
          {note.before}
          <sup>{note.number}</sup>
        </p>
      )}
      <dl className="import-compare">
        <div>
          <dt>As you typed it</dt>
          <dd dir="auto">
            <Runs runs={typedRuns(note.content)} />
          </dd>
        </div>
        {isSource && (
          <div>
            <dt>How it will print</dt>
            <dd dir="auto">
              <Printed runs={runs} />
            </dd>
          </div>
        )}
      </dl>
      <Suggested
        words={note.suggested}
        source={isSource ? (answer === null ? "open" : "confirmed") : null}
      />
      {isLost && (
        <div className="import-lost">
          <p dir="auto">
            These words would not be printed: <q>{left_over}</q>
          </p>
          {spelled !== null ? (
            <p dir="auto">{`The source spells this name “${spelled}”.`}</p>
          ) : isAfterTooLong(own) ? (
            <p>They are too long to stand after the source. Keep my words keeps all of them.</p>
          ) : (
            <Button
              onClick={() => {
                onAfter(id, own);
                say("They stand after the source now.");
                moves.to(id);
              }}
            >
              Add them after the source{which}
            </Button>
          )}
        </div>
      )}
      {answer === null && work?.isSkipped === true && (
        <p>{`You left out the source “${nameOfWork(work)}”, so your words stay as you typed them.`}</p>
      )}
      {answer !== null ? (
        <Answered
          about={name}
          onTakeBack={() => {
            give([{ kind: "note", item: id, value: null }]);
            moves.to(id);
          }}
        >
          {answer.as === "words"
            ? "Your words stay as they are"
            : `Confirmed${work === null ? "" : `: ${nameOfWork(work)}`}`}
        </Answered>
      ) : (
        <div className="actions">
          {(isRight || group === "own_words") && (
            <Button
              onClick={() => {
                decide([confirming(seen, after)]);
              }}
            >
              This is right{which}
            </Button>
          )}
          <Button
            onClick={() => {
              setChoosing(true);
            }}
          >
            {isRight ? "Another source" : "Choose a source"}
            {which}
          </Button>
          {group !== "own_words" && (
            <Button
              onClick={() => {
                decide([keepingWords(id)]);
              }}
            >
              Keep my words{which}
            </Button>
          )}
        </div>
      )}
      {isChoosing && (
        <ChooseSource
          {...{ desk, seen }}
          suffix={after}
          onClose={() => {
            setChoosing(false);
          }}
          onDone={(answers) => {
            setChoosing(false);
            decide(answers);
          }}
        />
      )}
    </>
  );
}
