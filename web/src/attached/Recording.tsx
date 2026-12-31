/** A recording with its transcript below it. Each line can be heard, cited, and corrected. */

import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useAction } from "../action";
import { attachedMessage } from "../messages";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";
import { useAttached } from "./AttachedProvider";
import { AddFile, OnTheirWay } from "./Attached";
import { CiteButton, Taken, useCite } from "./Cite";
import { Correct } from "./Correct";
import { Around, FindHere } from "./FindHere";
import { Highlighted } from "./Highlighted";
import { begunIn } from "./kept";
import { PassageList } from "./PassageList";
import { usePlace } from "./Reader";
import { pathOf, type AttachedServer } from "./server";
import type { Match, Part, Passage, Range, SourceFile } from "./types";
import { useFoundIn } from "./useFoundIn";
import { usePassages } from "./usePassages";
import { msOf, rangeOver, rangeWords, timeWords } from "./words";

const none: readonly Match[] = [];

/** Which line is said at this time, or was said last before it. -1 before the first. */
export function lineAt(lines: readonly Part[], ms: number): number {
  let [low, high] = [0, lines.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((lines[middle]?.starts_ms ?? 0) <= ms) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

function useLines(transcript: SourceFile | null) {
  const shared = useAttached();
  const { ended } = useSession();
  const [lines, setLines] = useState<Part[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  const server = shared?.server;
  const id = transcript?.id;
  useEffect(() => {
    if (server === undefined || id === undefined) return;
    let isWanted = true;
    server.parts(id).then(
      (all) => {
        if (!isWanted) return;
        setLines(all);
        setError(null);
      },
      (cause: unknown) => {
        if (!isWanted) return;
        const code = codeOf(cause);
        if (isEnded(code)) ended(code);
        else setError(code);
      },
    );
    return () => {
      isWanted = false;
    };
    // `ended` is another one at each render.
  }, [server, id, turn]);
  const put = useCallback((one: Part) => {
    setLines((all) => all && all.map((line) => (line.n === one.n ? one : line)));
  }, []);
  return {
    ...{ lines, error, put },
    again: () => {
      setTurn((now) => now + 1);
    },
  };
}

/** The first and the last line in which words are selected, or null. */
function useSelected(list: RefObject<HTMLElement | null>): readonly [number, number] | null {
  const [lines, setLines] = useState<readonly [number, number] | null>(null);
  useEffect(() => {
    const look = () => {
      const selection = document.getSelection();
      const range =
        selection === null || selection.isCollapsed || selection.rangeCount === 0
          ? null
          : selection.getRangeAt(0);
      const lineOf = (node: Node | undefined) => {
        const element = node instanceof Element ? node : node?.parentElement;
        const line = element?.closest<HTMLElement>("[data-line]");
        return line !== null && line !== undefined && list.current?.contains(line)
          ? Number(line.dataset.line)
          : null;
      };
      const first = lineOf(range?.startContainer);
      // Three presses select a line up to where the next one begins, with nothing of that.
      const last = lineOf(range?.endContainer);
      const isAtItsStart = range?.endOffset === 0 && last !== null && last > (first ?? last);
      const now =
        first === null
          ? null
          : ([first, Math.max(first, (last ?? first) - (isAtItsStart ? 1 : 0))] as const);
      setLines((before) => (before?.[0] === now?.[0] && before?.[1] === now?.[1] ? before : now));
    };
    document.addEventListener("selectionchange", look);
    return () => {
      document.removeEventListener("selectionchange", look);
    };
  }, [list]);
  return lines;
}

export function Recording(props: {
  recording: SourceFile | null;
  transcript: SourceFile | null;
  title: string;
}) {
  const { recording, transcript, title } = props;
  const { user_key } = useMe();
  const shared = useAttached();
  const { lines, error, put, again } = useLines(transcript);
  const { n, isNamed, find, go, setFind } = usePlace(transcript?.parts ?? 0);
  const finding = useFoundIn(find, { file: transcript?.id ?? 0 });
  const source = transcript?.source_id ?? recording?.source_id ?? 0;
  const passages = usePassages(source === 0 ? null : source);
  const { put: putPassage, again: lookAgain } = passages;
  /** Which one was kept a moment ago, so that it can be seen. */
  const [fresh, setFresh] = useState<number | null>(null);
  const kept = useCallback(
    (passage: Passage) => {
      putPassage(passage);
      setFresh(passage.id);
    },
    [putPassage],
  );
  /** The passages with this line are told that it is another one now. */
  const corrected = useCallback(
    (line: Part) => {
      put(line);
      lookAgain();
    },
    [put, lookAgain],
  );
  const { taken, unkept, cite } = useCite({ id: source, title }, kept);
  const saving = useAction();
  /** What the person has marked while listening, as it stands in the fields. */
  const [mark, setMark] = useState(noMark);
  /** Of the recording, in seconds, once it is known. */
  const [length, setLength] = useState(Infinity);
  /** Where what is heard began and is to stop, unless somebody moves to another place. */
  const until = useRef<Range | null>(null);
  const player = useRef<HTMLAudioElement>(null);
  const list = useRef<HTMLOListElement>(null);
  /** What is heard now, or was before it was stopped. Null until something is played. */
  const [second, setSecond] = useState<number | null>(null);
  const [isGone, setGone] = useState(false);
  const [corrects, setCorrects] = useState(
    () => transcript !== null && begunIn(user_key, transcript.id).length > 0,
  );
  const [open, setOpen] = useState<number | null>(() =>
    transcript === null ? null : (begunIn(user_key, transcript.id)[0] ?? null),
  );
  /** Only this one: another can be open by the time that it is saved. */
  const close = useCallback((n: number) => {
    setOpen((now) => (now === n ? null : now));
  }, []);
  const selected = useSelected(list);
  const now = second === null || lines === null ? -1 : lineAt(lines, second * 1000);
  const byLine = useMemo(() => {
    const found = new Map<number, Match[]>();
    for (const match of finding.found?.files[0]?.matches ?? [])
      found.set(match.n, [...(found.get(match.n) ?? []), match]);
    return found;
  }, [finding.found]);

  const play = useCallback((ms: number, ends: number | null = null) => {
    const element = player.current;
    if (element === null) return;
    until.current = ends === null ? null : { starts: ms / 1000, ends };
    element.currentTime = ms / 1000;
    setSecond(ms / 1000);
    // What goes wrong is told by the player itself.
    element.play().catch(() => undefined);
  }, []);

  // To the line that the address names, once it is there. It is heard from there on Play.
  const cued = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!isNamed || lines === null || cued.current === n) return;
    cued.current = n;
    list.current
      ?.querySelector(`[data-line="${n}"]`)
      ?.scrollIntoView({ block: "center", behavior: "instant" });
    const starts = lines[n]?.starts_ms;
    if (
      player.current !== null &&
      player.current.paused &&
      starts !== null &&
      starts !== undefined
    ) {
      player.current.currentTime = starts / 1000;
      setSecond(starts / 1000);
    }
  }, [isNamed, lines, n]);

  // The page goes along with the voice, unless the person is looking at another place.
  const last = useRef(-1);
  useEffect(() => {
    const rowOf = (n: number) => list.current?.querySelector(`[data-line="${n}"]`) ?? null;
    const [before, next] = [rowOf(last.current), rowOf(now)];
    const wasSeen = before === null || isSeen(before);
    last.current = now;
    if (next === null || player.current?.paused !== false || !wasSeen || isSeen(next)) return;
    next.scrollIntoView({ block: "center" });
  }, [now]);

  if (shared === null) return null;
  const own = (recording ?? transcript)?.id ?? 0;
  const marked = markOf(mark, length);
  const isMarking = mark.starts !== "" || mark.ends !== "";
  const [from, to] = selected ?? [now, now];
  const words = lines === null ? [] : lines.slice(Math.max(from, 0), to + 1);
  const begins = words[0]?.starts_ms ?? null;
  // Of the words that are selected, else of what was marked, else of the line that is heard.
  const range =
    (selected === null ? marked : null) ??
    (begins === null || (selected === null && isMarking)
      ? null
      : rangeOver(begins, Math.max(...words.map(({ ends_ms }) => ends_ms ?? 0))));
  const place =
    range !== null
      ? rangeWords(range)
      : second !== null && !isMarking
        ? timeWords(second * 1000)
        : null;
  const heardNow = () => player.current?.currentTime ?? second ?? 0;
  const save = () => {
    if (range === null) return;
    // By the time of the answer, the next one can be marked. Words that are selected are not it.
    const sent = selected === null ? mark : null;
    void saving.run(async () => {
      kept(await passages.add(own, range));
      setMark((now) => (now === sent ? noMark : now));
    });
  };
  return (
    <div className="attached-recording">
      <div className="attached-player">
        {recording !== null && (
          <audio
            ref={player}
            controls
            preload="metadata"
            aria-label={recording.file_name}
            src={`/api${pathOf(recording.id)}`}
            onTimeUpdate={(event) => {
              const { currentTime } = event.currentTarget;
              setSecond(currentTime);
              if (until.current === null || currentTime < until.current.ends) return;
              until.current = null;
              event.currentTarget.pause();
            }}
            onSeeking={(event) => {
              const from = until.current?.starts;
              if (from !== undefined && Math.abs(event.currentTarget.currentTime - from) > 0.5)
                until.current = null;
            }}
            onSeeked={(event) => {
              setSecond(event.currentTarget.currentTime);
            }}
            onDurationChange={(event) => {
              setLength(event.currentTarget.duration || Infinity);
            }}
            onLoadedMetadata={(event) => {
              // One that was asked for before the length was known.
              if (second !== null) event.currentTarget.currentTime = second;
            }}
            onError={() => {
              setGone(true);
            }}
          />
        )}
        <div className="actions">
          {recording !== null && (
            <Button
              onClick={() => {
                const element = player.current;
                if (element !== null) element.currentTime = Math.max(0, element.currentTime - 10);
              }}
            >
              Back 10 seconds
            </Button>
          )}
          {recording !== null &&
            (mark.starts === "" || mark.ends !== "" ? (
              <Button
                onClick={() => {
                  setMark({ starts: timeWords(heardNow() * 1000), ends: "" });
                }}
              >
                Start here
              </Button>
            ) : (
              <Button
                onClick={() => {
                  // Whoever presses in the same second means that second.
                  const [first, at] = [(msOf(mark.starts) ?? 0) / 1000, heardNow()];
                  const ends = Math.floor(at) === first ? first + 1 : Math.ceil(at);
                  setMark({ ...mark, ends: timeWords(ends * 1000) });
                }}
              >
                End here
              </Button>
            ))}
          {(range !== null || !isMarking) && (
            <CiteButton
              locator={place === null ? null : { type: "time", value: place }}
              onCite={(locator) => {
                cite(locator, own);
              }}
            />
          )}
          {range !== null && (selected !== null || isMarking) && (
            <Button
              busy={saving.busy}
              onPointerDown={(event) => {
                event.preventDefault(); // or the words would not be selected any more
              }}
              onClick={save}
            >
              Save the passage
            </Button>
          )}
        </div>
      </div>
      {isMarking && (
        <Marked
          {...{ mark, setMark, length }}
          isWrong={mark.starts !== "" && mark.ends !== "" && marked === null}
          onHear={
            marked === null
              ? null
              : () => {
                  play(marked.starts * 1000, marked.ends);
                }
          }
        />
      )}
      {saving.error !== null && (
        <Notice tone="error">
          <p>{attachedMessage(saving.error)}</p>
        </Notice>
      )}
      {isGone && recording !== null && (
        <Notice tone="error">
          <p>
            This recording cannot be played here. Either the connection is gone, or this browser
            does not know this kind of file. Reload the page to try again.
          </p>
        </Notice>
      )}
      <Taken {...{ taken, unkept }} />
      <PassageList
        {...{ passages, source, fresh }}
        files={[recording?.id, transcript?.id, transcript?.recording_id]}
        play={recording === null ? null : play}
        onCite={(range) => {
          cite({ type: "time", value: rangeWords(range) }, own);
        }}
      />
      {transcript === null && recording !== null && (
        <div className="attached-no-lines">
          <p className="quiet">
            It has no transcript yet. With one, you can find what is said and press a line to hear
            it. Make it in another program, and save it with its times, as an SRT or VTT file.
          </p>
          <OnTheirWay source={source} />
          <div className="actions">
            <AddFile kind="transcript" source={source} recording={recording.id} />
          </div>
        </div>
      )}
      {error !== null && (
        <Notice tone="error">
          <p>{attachedMessage(error)}</p>
          <Button onClick={again}>Try again</Button>
        </Notice>
      )}
      {transcript !== null && (
        <>
          <FindHere
            label="Find in this transcript"
            words={find}
            onWords={setFind}
            finding={finding}
          >
            {(match) => (
              <button
                type="button"
                onClick={() => {
                  cued.current = null; // also for the line that it named already
                  go(match.n);
                }}
              >
                <span className="quiet">{timeWords(match.starts_ms ?? 0)}</span>
                <Around match={match} />
              </button>
            )}
          </FindHere>
          <div className="attached-lines-head">
            <h2>Transcript</h2>
            <button
              type="button"
              className="link-button"
              aria-pressed={corrects}
              onClick={() => {
                setCorrects(!corrects);
                setOpen(null);
              }}
            >
              {corrects ? "Done correcting" : "Correct the words"}
            </button>
          </div>
          <p className="quiet">
            {corrects
              ? "Press the words of a line to correct them. Its times stay."
              : recording === null
                ? "Its recording is not here, so it cannot be heard. Select words to cite from when to when they are said."
                : "Press a line to hear it. Select words to cite from when to when they are said."}
          </p>
          {lines === null && error === null && <p className="loading">Opening the transcript</p>}
          {lines !== null && (
            <ol ref={list} className={corrects ? "attached-lines" : "attached-lines plays"}>
              {lines.map((line) => (
                <Line
                  key={line.n}
                  {...{ line, corrects, server: shared.server, file: transcript.id }}
                  play={recording === null ? null : play}
                  isNow={line.n === now}
                  isOpen={line.n === open}
                  matches={byLine.get(line.n) ?? none}
                  {...{ setOpen, close }}
                  put={corrected}
                />
              ))}
            </ol>
          )}
        </>
      )}
    </div>
  );
}

interface Mark {
  starts: string;
  ends: string;
}

const noMark: Mark = { starts: "", ends: "" };

/** Null until both are times, one after the other, in a recording of this length. */
function markOf({ starts, ends }: Mark, length: number): Range | null {
  const [first, last] = [onlyMs(starts), onlyMs(ends)];
  return first === null || last === null || last <= first || last > Math.ceil(length) * 1000
    ? null
    : { starts: first / 1000, ends: last / 1000 };
}

/** Without anything after the time. */
const onlyMs = (words: string) => (/^[\s\d:]+$/.test(words) ? msOf(words) : null);

/** The passage that is being marked. A press comes late now and then, so its times can be typed. */
function Marked(props: {
  mark: Mark;
  setMark: (mark: Mark) => void;
  isWrong: boolean;
  length: number;
  /** Null until it has an end. */
  onHear: (() => void) | null;
}) {
  const { mark, setMark, isWrong, length, onHear } = props;
  const id = useId();
  const field = (name: keyof Mark, label: string) => (
    <div className="field">
      <label htmlFor={`${id}-${name}`}>{label}</label>
      <input
        id={`${id}-${name}`}
        type="text"
        autoComplete="off"
        maxLength={12}
        aria-invalid={isWrong || undefined}
        aria-describedby={isWrong ? `${id}-wrong` : undefined}
        value={mark[name]}
        onChange={(event) => {
          setMark({ ...mark, [name]: event.target.value });
        }}
      />
    </div>
  );
  return (
    <section className="attached-mark" aria-label="Passage that you mark">
      <div className="attached-mark-times">
        {field("starts", "Start")}
        {field("ends", "End")}
        {onHear !== null && <Button onClick={onHear}>Hear it</Button>}
        <Button
          onClick={() => {
            setMark(noMark);
          }}
        >
          Clear
        </Button>
      </div>
      {isWrong && (
        <p id={`${id}-wrong`} role="alert">
          Type two times, such as 12:34 and 13:10, with the end after the start.
          {Number.isFinite(length) &&
            ` The recording ends at ${timeWords(Math.ceil(length) * 1000)}.`}
        </p>
      )}
    </section>
  );
}

function isSeen(element: Element): boolean {
  const { top, bottom } = element.getBoundingClientRect();
  return bottom > 0 && top < window.innerHeight;
}

interface LineProps {
  line: Part;
  file: number;
  server: AttachedServer;
  /** Null without a recording. */
  play: ((ms: number, until?: number) => void) | null;
  corrects: boolean;
  isNow: boolean;
  isOpen: boolean;
  matches: readonly Match[];
  setOpen: (n: number) => void;
  close: (n: number) => void;
  put: (line: Part) => void;
}

/** There can be thousands, and with each second only two are not as they were. */
const Line = memo(function Line(props: LineProps) {
  const { line, file, server, play, corrects, isNow, isOpen, matches, setOpen, close, put } = props;
  const { n, words, starts_ms } = line;
  const ms = starts_ms ?? 0;
  const time = timeWords(ms);
  return (
    <li data-line={n} aria-current={isNow ? "true" : undefined}>
      {play === null ? (
        <span className="attached-time">{time}</span>
      ) : (
        <button
          type="button"
          className="attached-time"
          aria-label={`Play from ${time}`}
          onClick={() => {
            play(ms);
          }}
        >
          {time}
        </button>
      )}
      {isOpen && corrects ? (
        <Correct
          {...{ server, file, part: line }}
          label={`Words at ${time}`}
          oneLine
          onSaved={(saved) => {
            put(saved);
          }}
          onClose={() => {
            close(n);
          }}
        />
      ) : corrects ? (
        <button
          type="button"
          dir="auto"
          className="attached-line attached-line-opens"
          onClick={() => {
            setOpen(n);
          }}
        >
          <Highlighted words={words === "" ? "(no words)" : words} matches={matches} />
        </button>
      ) : (
        // For a mouse or a finger. The keyboard and a screen reader have the button before it.
        <span
          dir="auto"
          className="attached-line"
          onClick={() => {
            // Whoever has just selected words in it wants to cite them.
            if (document.getSelection()?.isCollapsed !== false) play?.(ms);
          }}
        >
          <Highlighted words={words} matches={matches} />
        </span>
      )}
    </li>
  );
});
