/** Bringing in a Word file: sending it, checking what was found, and making the book of it. */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Link, NavLink, useNavigate, useParams } from "react-router";
import { useAction } from "../action";
import { importMessage, messageFor } from "../messages";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { useFormatter } from "../sources/formatter";
import { useSources } from "../sources/SourcesProvider";
import { Answering, answeringOf } from "../transfer/answering";
import { aboutAnswer, bookOf, leftIn, undoing, type Book } from "../transfer/book";
import { BringIn, HasStayed, IsIn } from "../transfer/BringIn";
import { Chapters } from "../transfer/Chapters";
import { intoLibrary } from "../transfer/wordPhotos";
import type { Desk } from "../transfer/desk";
import { Notes } from "../transfer/Notes";
import { Other, othersIn } from "../transfer/Other";
import { Pictures } from "../transfer/Pictures";
import { BeingRead, BeingSent, Begin, ChooseFile, Failed, NotRead } from "../transfer/Send";
import { Signs } from "../transfer/Signs";
import type { Found, Import as Sent, Stayed } from "../transfer/types";
import { useImport, type Importing } from "../transfer/useImport";
import { piecesIn, refusedWords, suggestionsIn } from "../transfer/words";
import { typedFor } from "../transfer/WorkForm";
import { Works } from "../transfer/Works";
import { Button, ButtonLink } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Float } from "../ui/Float";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Title } from "../ui/Title";
import { useMedia } from "../useMedia";
import { useOutline } from "../writing/outline";
import { count, counted } from "../writing/words";
import { NotFound } from "./NotFound";

export function Import() {
  const importing = useImport();
  const { now, error, why, look, isLong } = importing;
  const { "*": step = "" } = useParams();
  /** What stayed in the outline when the rest was just taken out. */
  const [stayed, setStayed] = useState<{ id: number; pieces: Stayed[] } | null>(null);
  /** After this one, another file is to be chosen. */
  const [another, setAnother] = useState<number | null>(null);
  if (steps.every(({ path }) => path !== step) && step !== "") return <NotFound />;
  if (now?.state === "ready")
    return (
      <Check
        key={now.id}
        {...{ importing, now, step }}
        stayed={stayed?.id === now.id ? stayed.pieces : null}
        onOut={(pieces) => {
          setStayed({ id: now.id, pieces });
        }}
        onIn={() => {
          setStayed(null);
        }}
      />
    );
  let body: ReactNode;
  if (now === undefined)
    body =
      error === null ? (
        <p className="loading" role="status">
          Looking for your Word file
        </p>
      ) : (
        <div className="column">
          <Title>Bring in a Word file</Title>
          <Failed code={error} />
          <div className="actions">
            <Button onClick={() => void look()}>Try again</Button>
          </div>
        </div>
      );
  else if (now === null || (now.state === "brought_in" && another === now.id))
    body = (
      <Begin
        importing={importing}
        isAnother={now !== null}
        onBack={() => {
          setAnother(null);
        }}
      />
    );
  else if (now.state === "sending") body = <BeingSent {...{ importing, now }} />;
  else if (now.state === "reading") body = <BeingRead {...{ now, isLong }} />;
  else if (now.state === "failed") body = <NotRead {...{ importing, now }} />;
  else
    body = (
      <Finished
        {...{ importing, now }}
        onOut={(pieces) => {
          setStayed({ id: now.id, pieces });
        }}
        onAnother={() => {
          setAnother(now.id);
        }}
      />
    );
  return (
    <Layout menu account>
      {why !== null && (
        <div className="column">
          <Failed code={why} />
        </div>
      )}
      {body}
    </Layout>
  );
}

function Finished(props: {
  importing: Importing;
  now: Sent;
  onOut: (stayed: Stayed[]) => void;
  onAnother: () => void;
}) {
  const { importing, now, onOut, onAnother } = props;
  const { server, show } = importing;
  const { reload } = useOutline();
  const [found, setFound] = useState<Found | null>(null);
  useEffect(() => {
    let isWanted = true;
    // Only to say how many there are. The page is of use without that.
    server.found(now.id).then(
      (all) => {
        if (isWanted) setFound(all);
      },
      () => undefined,
    );
    return () => {
      isWanted = false;
    };
  }, [server, now.id]);
  const open = useMemo(
    () => (found === null ? 0 : leftIn(bookOf(found, asMap(found), null)).footnotes),
    [found],
  );
  return (
    <IsIn
      now={now}
      what={found === null ? null : piecesIn(found)}
      open={open}
      marks={found?.kept.index_marks ?? 0}
      pictures={found?.pictures.length ?? 0}
      onAnother={onAnother}
      onTakeOut={async () => {
        const stayed = await server.takeOut(now.id);
        onOut(stayed);
        void reload();
        show({ ...now, state: "ready", brought_in_at: null, stayed: inBook(stayed) });
      }}
    />
  );
}
const inBook = (stayed: readonly Stayed[]) => stayed.filter(({ in_trash }) => !in_trash);
const asMap = (found: Found) =>
  new Map(
    found.answers.flatMap(({ kind, item, value }) =>
      value === null ? [] : [[`${kind} ${item}`, value] as const],
    ),
  );

// --- checking what was found

/** The window is wide enough for the list of steps beside one of them. */
const WIDE = "(width >= 64rem)";

type Left = ReturnType<typeof leftIn>;
interface Step {
  path: string;
  name: string;
  about: string;
  /** How much of it there is, and how much is left. */
  all: (book: Book) => string;
  left: (book: Book, left: Left) => string | null;
  /** Whether there is anything in it to be answered. */
  asks: boolean;
  show: (desk: Desk) => ReactNode;
}

const steps: readonly Step[] = [
  {
    ...{ path: "chapters", name: "Chapters", asks: true },
    about: "These go to the end of your outline, in this order. You can move them there.",
    all: ({ found }) => piecesIn(found),
    left: (_, { chapters }) => (chapters === 0 ? null : `${count(chapters)} without a title`),
    show: (desk) => <Chapters desk={desk} />,
  },
  {
    ...{ path: "sources", name: "Sources", asks: true },
    about:
      "Every source that your bibliography or a footnote speaks of. The book writes its footnotes and its bibliography from these.",
    all: ({ works }) => counted(works.length, "source"),
    left: (_, { sources }) => (sources === 0 ? null : `${count(sources)} to check`),
    show: (desk) => <Works desk={desk} />,
  },
  {
    ...{ path: "footnotes", name: "Footnotes", asks: true },
    about:
      "See whether each means the source that was found for it. Until you confirm one, it stays just as you typed it.",
    all: ({ notes }) => counted(notes.length, "footnote"),
    left: (_, { footnotes }) => (footnotes === 0 ? null : `${count(footnotes)} to check`),
    show: (desk) => <Notes desk={desk} />,
  },
  {
    ...{ path: "places", name: "Places marked ##", asks: true },
    about:
      "Each gets a Come back mark in the chapter, and the signs are taken out. Leave out the marks you no longer need.",
    all: ({ signs }) => counted(signs.length, "place"),
    left: (_, { places }) => (places === 0 ? null : `${count(places)} to look at`),
    show: (desk) => <Signs desk={desk} />,
  },
  {
    ...{ path: "pictures", name: "Pictures", asks: false },
    about: "Every picture in the file, with its caption and its credit.",
    all: ({ found }) => counted(found.pictures.length, "picture"),
    left: ({ found }) => {
      const blurred = found.pictures.filter(({ is_sharp }) => is_sharp === false).length;
      return blurred === 0 ? null : `${count(blurred)} not sharp enough`;
    },
    show: (desk) => <Pictures desk={desk} />,
  },
  {
    ...{ path: "found", name: "Also found", asks: false },
    about: "What is not in the chapters just as it was in Word, and what is kept for later.",
    all: ({ found }) => counted(othersIn(found), "thing to know", "things to know"),
    left: () => null,
    show: (desk) => <Other desk={desk} />,
  },
];

interface News {
  words: string;
  undo: () => void;
}

function Check(props: {
  importing: Importing;
  now: Sent;
  step: string;
  stayed: Stayed[] | null;
  onIn: () => void;
  onOut: (stayed: Stayed[]) => void;
}) {
  const { importing, now } = props;
  const { server } = importing;
  const { user_key } = useMe();
  const { ended } = useSession();
  const [found, setFound] = useState<Found | null>(null);
  const [answering, setAnswering] = useState<Answering | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const latest = useRef(ended);
  useEffect(() => {
    latest.current = ended;
  });
  useEffect(() => {
    let isWanted = true;
    const asked = performance.now();
    server.found(now.id).then(
      (all) => {
        if (!isWanted) return;
        setFound(all);
        setAnswering(answeringOf(server, user_key, now.id, all.answers, asked));
        setError(null);
      },
      (cause: unknown) => {
        if (!isWanted) return;
        const code = codeOf(cause);
        if (isEnded(code)) latest.current(code);
        else setError(code);
      },
    );
    return () => {
      isWanted = false;
    };
  }, [server, user_key, now.id, round]);
  if (found === null || answering === null)
    return (
      <Layout menu account>
        {error === null ? (
          <p className="loading" role="status">
            Opening what was found
          </p>
        ) : (
          <div className="column">
            <Title>What was found</Title>
            <Failed code={error} />
            <div className="actions">
              <Button
                onClick={() => {
                  setRound(round + 1);
                }}
              >
                Try again
              </Button>
            </div>
          </div>
        )}
      </Layout>
    );
  return <Checking {...props} {...{ found, answering }} />;
}

function Checking(props: {
  importing: Importing;
  now: Sent;
  step: string;
  stayed: Stayed[] | null;
  onIn: () => void;
  onOut: (stayed: Stayed[]) => void;
  found: Found;
  answering: Answering;
}) {
  const { importing, now, step, stayed, onIn, onOut, found, answering } = props;
  const { server, look, show, why, tell } = importing;
  const { user_key } = useMe();
  const { state: session, ended, hold } = useSession();
  const { sources, edition, reload: readSources } = useSources();
  const { formatter, tryAgain } = useFormatter(sources === null ? null : edition);
  const outline = useOutline();
  const navigate = useNavigate();
  const decided = useSyncExternalStore(answering.subscribe, answering.now);
  const { answers, waiting, error, refused, isOver } = decided;
  const book = useMemo(() => bookOf(found, answers, sources), [found, answers, sources]);
  const [news, setNews] = useState<News | null>(null);
  const [asks, setAsks] = useState(false);
  const [said, setSaid] = useState("");

  const isIn = session.status === "in" && session.expired === undefined;
  useEffect(() => {
    if (isIn) answering.go();
  }, [isIn, answering]);
  useEffect(() => hold(() => answering.now().waiting > 0), [hold, answering]);
  // Another window may have answered since this one was last looked at.
  useEffect(() => {
    const see = () => {
      if (isIn && document.visibilityState === "visible") answering.refresh();
    };
    document.addEventListener("visibilitychange", see);
    return () => {
      document.removeEventListener("visibilitychange", see);
    };
  }, [isIn, answering]);
  const latest = useRef({ ended, look, tell });
  useEffect(() => {
    latest.current = { ended, look, tell };
  });
  useEffect(() => {
    if (error !== null && isEnded(error)) latest.current.ended(error);
  }, [error]);
  // It was brought in or discarded in another window.
  useEffect(() => {
    if (isOver === null) return;
    if (isOver === "lost") latest.current.tell("too_late");
    void latest.current.look();
  }, [isOver]);
  // What it says is about this step.
  const [saidAt, setSaidAt] = useState(step);
  if (saidAt !== step) {
    setSaidAt(step);
    setSaid("");
    setNews(null);
  }

  const desk: Desk = {
    ...{ importId: now.id, book, decided, library: sources, formatter },
    tryAgain,
    give: (given, words, onUndo) => {
      const before = undoing(answers, given);
      answering.give(given);
      setSaid("");
      setNews(
        words === undefined
          ? null
          : {
              words,
              undo: () => {
                answering.give(before);
                setNews(null);
                onUndo?.();
              },
            },
      );
    },
    type: (answer) => {
      answering.give([answer], true);
    },
    say: setSaid,
  };
  const bringIn = async (onStep: (words: string) => void) => {
    await answering.settled();
    const pictures = found.pictures.map(({ n }) => n);
    const say = (done: number) => {
      onStep(`Putting its pictures into your photos: ${count(done)} of ${count(pictures.length)}`);
    };
    try {
      if (pictures.length > 0) say(0);
      await intoLibrary(server, now.id, pictures, say);
    } catch (cause) {
      // The book can do without. Those that are missing can be put in later.
      if (isEnded(codeOf(cause))) throw cause;
    }
    onStep("Bringing in the chapters");
    try {
      await server.bringIn(now.id);
    } catch (cause) {
      const there = await look(); // it may be in all the same
      if (there?.state !== "brought_in") throw cause;
    }
    onIn();
    void outline.reload();
    void readSources();
    void navigate("/import");
    // The answer says it already, and asking again might not be possible.
    show({ ...now, state: "brought_in", brought_in_at: now.brought_in_at ?? now.created_at });
  };
  const isEnding = error !== null && isEnded(error);
  const isFailing = error !== null && !isEnding && waiting > 0;
  const isWide = useMedia(WIDE);
  const state = <Kept waiting={waiting} isFailing={isFailing || (isEnding && waiting > 0)} />;
  const bring = (
    <Button
      kind="main"
      onClick={() => {
        setAsks(true);
      }}
    >
      Bring it in
    </Button>
  );
  const at = steps.find(({ path }) => path === step);
  return (
    // The bar of a phone or a tablet has no room for it, so it stands at the top of the step.
    <Layout menu account state={isWide && state}>
      {at === undefined ? (
        <Overview {...{ importing, now, book, stayed, answering }}>{bring}</Overview>
      ) : (
        <OneStep key={at.path} {...{ at, desk, isWide, state }}>
          {bring}
        </OneStep>
      )}
      {/* Not beside its button, which moves when a tablet is turned. */}
      {asks && (
        <BringIn
          book={book}
          typed={typedFor(user_key, now.id).length}
          here={now.stayed}
          stayed={stayed ?? []}
          onBringIn={bringIn}
          onTakeOut={async () => {
            const left = await server.takeOut(now.id);
            onOut(left);
            show({ ...now, stayed: inBook(left) });
            void outline.reload();
          }}
          onClose={() => {
            setAsks(false);
          }}
        />
      )}
      <p className="sr-only" role="status">
        {said}
      </p>
      <Float
        error={
          isFailing
            ? `What you decided last is not saved yet. ${messageFor(error)} It is kept in this browser until then.`
            : refused.length > 0
              ? refusedWords(refused.map((one) => aboutAnswer(book, one)))
              : why !== null
                ? importMessage(why)
                : null
        }
        news={news?.words ?? null}
      >
        <div className="actions">
          {isFailing ? (
            <Button onClick={answering.go}>Try now</Button>
          ) : (
            <>
              {refused.length === 0 && why === null && news !== null && (
                <Button onClick={news.undo}>Undo</Button>
              )}
              <Button
                onClick={() => {
                  if (refused.length > 0) answering.forgetRefused();
                  else if (why !== null) tell(null);
                  else setNews(null);
                }}
              >
                Close
              </Button>
            </>
          )}
        </div>
      </Float>
    </Layout>
  );
}

function Kept({ waiting, isFailing }: { waiting: number; isFailing: boolean }) {
  // A moment of saving after each answer is nothing to be told of aloud.
  return (
    <span className={isFailing ? "save-state save-state-failed" : "save-state"}>
      {isFailing ? (
        "Not saved yet"
      ) : waiting > 0 ? (
        "Saving…"
      ) : (
        <>
          <Icon name="check" />
          All answers saved
        </>
      )}
    </span>
  );
}

/** How much of a step is left, with a sign for those that have nothing left. */
function StepState({ step, book, left }: { step: Step; book: Book; left: Left }) {
  const words = step.left(book, left);
  if (words !== null) return <span className={step.asks ? "import-left" : "quiet"}>{words}</span>;
  if (!step.asks) return null;
  return (
    <span className="import-done">
      <Icon name="check" />
      Nothing left
    </span>
  );
}

function Overview(props: {
  importing: Importing;
  now: Sent;
  book: Book;
  stayed: Stayed[] | null;
  answering: Answering;
  children: ReactNode;
}) {
  const { importing, now, book, stayed, answering, children } = props;
  const left = leftIn(book);
  const suggested = suggestionsIn(book.found);
  const [chosen, setChosen] = useState<File | null>(null);
  const { busy, error, run } = useAction();
  return (
    <div className="import-overview">
      <Title>What was found</Title>
      {stayed !== null && <HasStayed stayed={stayed} />}
      <p className="lead" dir="auto">
        {`This is what was found in “${now.file_name}”. Look at as much of it as you like, in any order, and stop whenever you want to. Each answer is saved at once.`}
      </p>
      <ol className="import-steps">
        {steps.map((step) => (
          <li key={step.path}>
            <Link to={`/import/${step.path}`}>{step.name}</Link>
            <span className="quiet">{step.all(book)}</span>
            <StepState {...{ step, book, left }} />
          </li>
        ))}
      </ol>
      {suggested !== null && <p>{suggested}</p>}
      <p>
        Nothing goes into your book before you press “Bring it in”. You can do that now, and confirm
        the rest in the chapters later.
      </p>
      <Failed code={error} />
      <div className="actions">
        {children}
        <ChooseFile kind="plain" busy={busy} onFile={setChosen}>
          Send another file
        </ChooseFile>
      </div>
      {chosen !== null && (
        <Dialog
          title="Send this file in place of the other?"
          onClose={() => {
            setChosen(null);
          }}
        >
          <p dir="auto">
            {`What was found in “${now.file_name}” goes, and “${chosen.name}” is read. What you decided about sources and footnotes is kept wherever their words are the same. Titles, and what you said about the places marked ##, are asked for again.`}
          </p>
          <div className="actions">
            <Button
              onClick={() => {
                setChosen(null);
                void run(async () => {
                  await answering.settled(); // what is kept of them, the server has to have
                  await importing.replace(chosen);
                });
              }}
            >
              Send it
            </Button>
            <Button
              kind="main"
              data-focus=""
              onClick={() => {
                setChosen(null);
              }}
            >
              Go on with this one
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function OneStep(props: {
  at: Step;
  desk: Desk;
  isWide: boolean;
  /** Whether the answers are saved. */
  state: ReactNode;
  children: ReactNode;
}) {
  const { at, desk, isWide, state, children } = props;
  const { book } = desk;
  const left = leftIn(book);
  const next = steps[steps.indexOf(at) + 1];
  return (
    <div className="import">
      {isWide && (
        <nav aria-label="Steps" className="import-side">
          <Link to="/import" className="link link-tall source-back">
            <Icon name="right" />
            What was found
          </Link>
          <ul>
            {steps.map((step) => (
              <li key={step.path}>
                <NavLink to={`/import/${step.path}`}>
                  <span>{step.name}</span>
                  <StepState {...{ step, book, left }} />
                </NavLink>
              </li>
            ))}
          </ul>
          {children}
        </nav>
      )}
      <div className="import-step">
        {!isWide && (
          <div className="import-top">
            <Link to="/import" className="link link-tall source-back">
              <Icon name="right" />
              What was found
            </Link>
            {state}
          </div>
        )}
        <Title>{at.name}</Title>
        <p className="import-about-step">{at.about}</p>
        {at.show(desk)}
        <div className="import-foot">
          {next !== undefined && (
            <ButtonLink to={`/import/${next.path}`}>{`Next: ${next.name}`}</ButtonLink>
          )}
          {!isWide && children}
        </div>
      </div>
    </div>
  );
}
