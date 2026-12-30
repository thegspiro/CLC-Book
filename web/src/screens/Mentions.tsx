import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, NavigationType, useNavigationType, useSearchParams } from "react-router";
import { untilEnterIsUp } from "../held";
import { keepOpened, openedBy } from "../mentions/opened";
import { OpenPieces } from "../mentions/OpenPieces";
import { Places } from "../mentions/Places";
import { spotsOf, type Answer, type OpenPiece, type Spot } from "../mentions/types";
import { useMentions } from "../mentions/useMentions";
import { placesIn } from "../mentions/words";
import { YesToAll } from "../mentions/YesToAll";
import { messageFor } from "../messages";
import { useMe } from "../session";
import { folded } from "../sources/search";
import { isListed } from "../subjects/search";
import { useSubjects } from "../subjects/SubjectsProvider";
import type { Subject } from "../subjects/types";
import { Button } from "../ui/Button";
import { Float } from "../ui/Float";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { useOutline } from "../writing/outline";
import { WaitingWords } from "../writing/UnsentWords";
import { count, counted } from "../writing/words";
import { NotFound } from "./NotFound";

/** /people/mentions, and with ?of=12 for that record alone */
export function Mentions() {
  const [given] = useSearchParams();
  const of = given.get("of");
  const { subjects, error, reload, endOf } = useSubjects();
  if (subjects === null)
    return (
      <Layout menu account>
        <div className="find mentions">
          {error === null ? (
            <p className="loading" role="status">
              Opening the list
            </p>
          ) : (
            <>
              <Title>Find mentions</Title>
              <Notice tone="error">
                <p>{messageFor(error)}</p>
              </Notice>
              <div className="actions">
                <Button onClick={() => void reload()}>Try again</Button>
              </div>
            </>
          )}
        </div>
      </Layout>
    );
  const about = of === null ? null : endOf(Number(of));
  if (of !== null && about === null) return <NotFound />;
  return (
    <Layout menu account>
      <Look key={about?.id ?? "all"} {...{ about, subjects }} />
    </Layout>
  );
}

const none: OpenPiece[] = [];
const idsOf = (spots: Spot[]) => spots.map(({ id }) => id).join(" ");

/** The names as they stand in the text, each with its places, the most frequent first. */
function namesIn(spots: Spot[]) {
  const names = new Map<string, { words: string; spots: Spot[] }>();
  for (const spot of spots) {
    const { words } = spot.mention;
    const key = folded(words);
    const name = names.get(key) ?? { words, spots: [] };
    name.spots.push(spot);
    names.set(key, name);
  }
  return new Map([...names].sort(([, a], [, b]) => b.spots.length - a.spots.length));
}

function Look({ about, subjects }: { about: Subject | null; subjects: Subject[] }) {
  const { user_key } = useMe();
  const { error: failure, uncertain, reload, clearError } = useOutline();
  const { reload: readSubjects } = useSubjects();
  const [refused, setRefused] = useState(false);
  const [name, setName] = useState("");
  /** All places of a name, as they were when the button for them was pressed. */
  const [asks, setAsks] = useState<{ key: string; words: string; spots: Spot[] } | null>(null);
  const byId = useMemo(() => new Map(subjects.map((one) => [one.id, one])), [subjects]);
  const subjectOf = (id: number) => byId.get(id) ?? null;
  const id = about?.id ?? null;
  const isUsed = about === null ? subjects.some(isListed) : isListed(about);
  const mentions = useMentions(id, { refused, isUsed }, (one) => byId.get(one)?.name);
  const { found, answered, error, news, busy, again } = mentions;
  const line = useRef<HTMLParagraphElement>(null);
  const names = useId();

  const every = useMemo(() => (found === null ? [] : spotsOf(found)), [found]);
  const open = every.filter((spot) => !answered.has(spot.id));
  const groups = namesIn(open);
  // Once all of a name are answered, the others are shown again.
  const key = groups.has(name) ? name : groups.size === 1 ? [...groups.keys()][0] : undefined;
  const group = key === undefined ? undefined : groups.get(key);
  // A yes is only for what the question was about.
  if (asks !== null && idsOf(asks.spots) !== idsOf(groups.get(asks.key)?.spots ?? [])) {
    setAsks(null);
    mentions.tell(
      `Nothing was tagged yet, because the places with “${asks.words}” have changed in the meantime. These are the places as they are now.`,
    );
  }
  const spots = groups.has(name) && group !== undefined ? group.spots : open;
  const pieces = new Map<number, Spot[]>();
  for (const spot of spots) pieces.set(spot.piece.id, [...(pieces.get(spot.piece.id) ?? []), spot]);

  // One that somebody has added since the list was read.
  const isUnknown = every.some(({ mention }) => mention.subject_ids.some((one) => !byId.has(one)));
  const read = useRef(readSubjects);
  useEffect(() => {
    read.current = readSubjects;
  });
  useEffect(() => {
    if (isUnknown) void read.current();
  }, [isUnknown]);

  // Back leads to the place that was opened.
  const way = useNavigationType();
  const [cameBackTo] = useState(() => {
    const opened = way === NavigationType.Pop ? openedBy(user_key) : null;
    return opened?.about === id ? opened.id : null;
  });
  const isBack = useRef(cameBackTo === null);
  useLayoutEffect(() => {
    if (isBack.current || found === null) return;
    isBack.current = true;
    const { activeElement } = document;
    // Whoever has pressed something meanwhile is not taken away from it.
    if (activeElement !== document.body && activeElement?.localName !== "h1") return;
    (rowOf("place", cameBackTo) ?? line.current)?.focus();
  }, [found, cameBackTo]);

  // After an answer the focus goes on to the next place, or if that goes too, to the count.
  const next = useRef<string | null>(null);
  const isAnswered = useRef(false);
  useLayoutEffect(() => {
    if (!isAnswered.current) return;
    if (document.activeElement === document.body)
      (rowOf("answer", next.current) ?? line.current)?.focus();
    // Until the list was read again, as that place can be gone from it.
    isAnswered.current = busy;
  });
  const answer = (given: Answer[]) => {
    untilEnterIsUp(); // held too long, it would answer the next one as well
    const gone = new Set(given.map(({ spot }) => spot.id));
    const last = spots.findLastIndex((spot) => gone.has(spot.id));
    const left = [...spots.slice(last + 1), ...spots.slice(0, last).reverse()];
    next.current = left.find((spot) => !gone.has(spot.id))?.id ?? null;
    isAnswered.current = true;
    mentions.answer(given);
  };

  const area = "All people and places";
  const isCut = found !== null && found.shown < found.total;
  const say = () => {
    if (found === null) return error === null ? "Looking through the book" : "";
    if (open.length === 0) {
      if (isCut) return "Looking for more";
      const whose = about === null ? "" : ` for “${about.name}”`;
      if (refused) return `There is no place that was said no to${whose}.`;
      return found.waiting > 0
        ? `There is no place to ask about now${whose}.`
        : `There is no place left to ask about${whose}.`;
    }
    const total = found.total - (every.length - open.length);
    const all = counted(total, "place");
    if (isCut)
      return `${all}. These are the first ${count(open.length)}. More come once you have answered them.`;
    return spots.length < open.length ? `${count(spots.length)} of ${all}` : placesIn(open, total);
  };
  return (
    <>
      <div className="find mentions">
        <WaitingWords />
        <Link
          to={about === null ? "/people" : `/people/${about.id}`}
          className="link link-tall source-back"
        >
          <Icon name="right" />
          {about === null ? area : <span dir="auto">Back to “{about.name}”</span>}
        </Link>
        <Title>{about === null ? "Find mentions" : `Find mentions of “${about.name}”`}</Title>
        {!isUsed ? (
          <p>
            {about === null
              ? "There is no person, place, or thing in your list yet, so there is no name to look for. Add one first."
              : "This was removed from the list, so its names are not looked for."}
          </p>
        ) : (
          <>
            <p className="mentions-about">
              {refused
                ? "Here the answer was no: the name is about someone or something else. Press Ask me again to have a place back among the others."
                : `These are the places in the book that have ${about === null ? "a name from your list" : "one of its names"} and no tag for it. A yes puts a tag on the name, for the index. It changes no word. After a no, you are not asked about that place again.`}
            </p>
            <div className="mentions-how">
              <label className="tick">
                <input
                  type="checkbox"
                  checked={refused}
                  onChange={(event) => {
                    setRefused(event.target.checked);
                    setName("");
                    isAnswered.current = false;
                  }}
                />
                Show those that were said no to
              </label>
              {about !== null && groups.size > 1 && (
                <div className="field">
                  <label htmlFor={names}>Only this name</label>
                  <span className="source-select">
                    <select
                      id={names}
                      value={groups.has(name) ? name : ""}
                      onChange={(event) => {
                        setName(event.target.value);
                      }}
                    >
                      <option value="">All of its names</option>
                      {[...groups].map(([key, { words, spots }]) => (
                        <option key={key} value={key}>
                          {words} ({counted(spots.length, "place")})
                        </option>
                      ))}
                    </select>
                    <Icon name="down" />
                  </span>
                </div>
              )}
            </div>
            {error?.about === "reading" && (
              <>
                <Notice tone="error">
                  <p>{messageFor(error.code)}</p>
                </Notice>
                <div className="actions">
                  <Button onClick={again}>Try again</Button>
                </div>
              </>
            )}
            <p ref={line} tabIndex={-1} className="find-count" role="status">
              {say()}
            </p>
            {about !== null && !refused && found !== null && found.waiting > 0 && (
              <p className="mentions-about">
                {found.waiting === 1
                  ? "1 place waits, because the name there is part of a longer name that somebody or something else has. You are asked about it only if the answer to the longer one is no. "
                  : `${count(found.waiting)} places wait, because the name there is part of a longer name that somebody or something else has. You are asked about them only if the answer to the longer ones is no. `}
                <Link to="/people/mentions" className="link">
                  Go to all mentions
                </Link>
              </p>
            )}
            {!refused && <OpenPieces open={found?.open ?? none} onLook={mentions.look} />}
            {about !== null &&
              !refused &&
              key !== undefined &&
              group !== undefined &&
              group.spots.length > 1 && (
                <div className="actions">
                  <Button
                    onClick={() => {
                      setAsks({ key, ...group });
                    }}
                  >
                    Yes to all {counted(group.spots.length, "place")} with “{group.words}”
                  </Button>
                </div>
              )}
            {[...pieces].map(([piece, own]) => (
              <Places
                key={piece}
                {...{ spots: own, count: own.length, about: id, refused, subjectOf }}
                onAnswer={(one) => {
                  answer([one]);
                }}
                onOpen={(opened) => {
                  keepOpened(user_key, { about: id, id: opened });
                }}
              />
            ))}
          </>
        )}
      </div>
      {asks !== null && about !== null && (
        <YesToAll
          {...{ spots: asks.spots, words: asks.words, subject: about, subjectOf }}
          onYes={() => {
            setAsks(null);
            setName(""); // then the others are shown
            answer(asks.spots.map((spot) => ({ say: "yes", spot, subject_id: about.id })));
          }}
          onClose={() => {
            setAsks(null);
          }}
        />
      )}
      <Float
        error={failure ?? (error?.about === "an answer" ? messageFor(error.code) : null)}
        news={news?.words ?? null}
      >
        <div className="actions">
          {failure !== null && uncertain && (
            <Button onClick={() => void reload().then(again)}>Look again</Button>
          )}
          {failure === null && news !== null && news.undo !== null && (
            <Button
              busy={busy}
              onClick={() => {
                if (news.undo !== null) mentions.undo(news.undo);
                line.current?.focus();
              }}
            >
              Undo
            </Button>
          )}
          <Button
            onClick={() => {
              if (failure !== null) clearError();
              mentions.clear();
            }}
          >
            Close
          </Button>
        </div>
      </Float>
    </>
  );
}

/** The link or the first button of a place. */
function rowOf(what: "place" | "answer", id: string | null): HTMLElement | null {
  if (id === null) return null;
  return (
    [...document.querySelectorAll<HTMLElement>(`[data-${what}]`)].find(
      (one) => one.dataset[what] === id,
    ) ?? null
  );
}
