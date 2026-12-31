/** A text, one page at a time: a picture of the page, and its words beside it. */

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { useAction } from "../action";
import { attachedMessage } from "../messages";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Notice } from "../ui/Notice";
import { count, counted } from "../writing/words";
import { useAttached } from "./AttachedProvider";
import { CiteButton, Taken, useCite } from "./Cite";
import { Correct, MOST_LETTERS } from "./Correct";
import { Around, FindHere } from "./FindHere";
import { Highlighted } from "./Highlighted";
import { begunIn } from "./kept";
import { pictureOf } from "./server";
import type { Part, SourceFile } from "./types";
import { useFoundIn } from "./useFoundIn";
import { locatorAt, pageOf, partAt, placeName } from "./words";

/** Which part the address names, and what is looked for in it. */
export function usePlace(parts: number) {
  const [params, setParams] = useSearchParams();
  const named = Number(params.get("part") ?? "0");
  const n = Number.isInteger(named) ? Math.min(Math.max(named, 0), Math.max(parts - 1, 0)) : 0;
  const set = (more: { part?: number; find?: string }) => {
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        for (const [name, value] of Object.entries(more))
          if (value === "") next.delete(name);
          else next.set(name, `${value}`);
        return next;
      },
      // Back leads to where the person came from, and not through every page.
      { replace: true },
    );
  };
  return {
    ...{ n, isNamed: params.has("part"), find: params.get("find") ?? "" },
    go: (part: number) => {
      set({ part });
    },
    setFind: (find: string) => {
      set({ find });
    },
  };
}

/** The words of this part, and of those that were read before. */
function usePart(file: SourceFile, n: number) {
  const shared = useAttached();
  const { ended } = useSession();
  const [parts, setParts] = useState<ReadonlyMap<number, Part>>(new Map());
  const [failed, setFailed] = useState<{ n: number; code: string } | null>(null);
  const [turn, setTurn] = useState(0);
  const { id, waiting } = file;
  const part = parts.get(n);
  const server = shared?.server;
  // One that waits is asked for once more as the machine gets on with the scans.
  const left = part?.scan === "waiting" ? waiting : 0;
  useEffect(() => {
    if (server === undefined) return;
    let isWanted = true;
    server.parts(id, n, 1).then(
      ([one]) => {
        if (!isWanted || one === undefined) return;
        setParts((now) => new Map(now).set(n, one));
        setFailed(null);
      },
      (cause: unknown) => {
        if (!isWanted) return;
        const code = codeOf(cause);
        if (isEnded(code)) ended(code);
        else setFailed({ n, code });
      },
    );
    return () => {
      isWanted = false;
    };
  }, [server, id, n, turn, left]);
  return {
    part,
    error: failed?.n === n ? failed.code : null,
    put: (one: Part) => {
      setParts((now) => new Map(now).set(one.n, one));
    },
    again: () => {
      setTurn((now) => now + 1);
    },
  };
}

export function Reader({ file, title }: { file: SourceFile; title: string }) {
  const { user_key } = useMe();
  const shared = useAttached();
  const { n, find, go, setFind } = usePlace(file.parts);
  const { part, error, put, again } = usePart(file, n);
  const finding = useFoundIn(find, { file: file.id });
  const { taken, unkept, cite } = useCite({ id: file.source_id, title });
  const [corrects, setCorrects] = useState(() => begunIn(user_key, file.id).includes(n));
  const here = useMemo(
    () => (finding.found?.files[0]?.matches ?? []).filter((match) => match.n === n),
    [finding.found, n],
  );
  const name = placeName(file, n);
  /** For an answer that comes when another page is open already. */
  const shown = useRef(n);
  useEffect(() => {
    shown.current = n;
  }, [n]);
  const isPdf = file.extension === "pdf";
  const turnTo = (to: number) => {
    setCorrects(begunIn(user_key, file.id).includes(to));
    go(to);
  };
  if (shared === null) return null;
  return (
    <div className={isPdf ? "attached-reader attached-reader-pdf" : "attached-reader"}>
      <div className="attached-bar">
        <Pages {...{ file, n }} onTurn={turnTo} />
        <div className="actions">
          <CiteButton locator={locatorAt(file, { n, ms: null })} onCite={cite} />
        </div>
      </div>
      <Taken {...{ taken, unkept }} />
      {file.has_pages && <PageNumbers key={n} {...{ file, n }} />}
      <div className="attached-both">
        {isPdf && <Picture key={n} {...{ file, n, name }} />}
        <section aria-label={`Words of ${name}`} className="attached-side">
          {error !== null && (
            <Notice tone="error">
              <p>{attachedMessage(error)}</p>
              <Button onClick={again}>Try again</Button>
            </Notice>
          )}
          {part === undefined && error === null && <p className="loading">Opening the page</p>}
          {part !== undefined &&
            (corrects ? (
              <Correct
                key={n}
                {...{ server: shared.server, file: file.id, part }}
                label={`Words of ${name}`}
                onSaved={(one) => {
                  put(one);
                  void shared.reload();
                  finding.again();
                }}
                onClose={() => {
                  if (shown.current === n) setCorrects(false);
                }}
              />
            ) : (
              <>
                {part.words === "" ? (
                  <p className="quiet">{nothingOn(part)}</p>
                ) : (
                  <div dir="auto" className="attached-words" tabIndex={-1}>
                    <Highlighted words={part.words} matches={here} />
                  </div>
                )}
                {part.words.length > MOST_LETTERS ? (
                  <p className="quiet">There are too many words here to correct them.</p>
                ) : (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      setCorrects(true);
                    }}
                  >
                    {part.words === "" ? "Type the words yourself" : "Correct the words"}
                  </button>
                )}
              </>
            ))}
        </section>
      </div>
      <FindHere label="Find in this text" words={find} onWords={setFind} finding={finding}>
        {(match) => (
          <button
            type="button"
            aria-current={match.n === n ? "true" : undefined}
            onClick={() => {
              turnTo(match.n);
            }}
          >
            <span className="quiet">{placeName(file, match.n)}</span>
            <Around match={match} />
          </button>
        )}
      </FindHere>
    </div>
  );
}

function nothingOn({ scan }: Part): string {
  if (scan === "waiting")
    return "This page is a picture of its words. They are being read, and are here in a while.";
  if (scan === "failed") return "This page is a picture of its words, and they could not be read.";
  return scan === "read"
    ? "No words were found in the picture of this page."
    : "There are no words on this page.";
}

function Pages(props: { file: SourceFile; n: number; onTurn: (to: number) => void }) {
  const { file, n, onTurn } = props;
  const id = useId();
  const number = pageOf(file, n);
  const shown = `${number ?? (file.has_pages ? "" : n + 1)}`;
  const [typed, setTyped] = useState<string | null>(null);
  const [isNone, setNone] = useState(false);
  const what = file.has_pages ? "page" : "part";
  const go = () => {
    if (typed === null || typed.trim() === "") return;
    const part = Number(typed) - 1;
    const isPart = Number.isInteger(part) && part >= 0 && part < file.parts;
    const to = file.has_pages ? partAt(file, typed) : isPart ? part : null;
    setNone(to === null);
    if (to === null) return;
    setTyped(null);
    onTurn(to);
  };
  const turn = (to: number) => {
    setTyped(null);
    setNone(false);
    onTurn(to);
  };
  const last = pageOf(file, file.parts - 1);
  return (
    <form
      className="attached-pages"
      onSubmit={(event) => {
        event.preventDefault();
        go();
      }}
    >
      <button
        type="button"
        className="tool"
        aria-label={`Previous ${what}`}
        aria-disabled={n === 0 || undefined}
        onClick={() => {
          if (n > 0) turn(n - 1);
        }}
      >
        <Icon name="right" />
      </button>
      <label htmlFor={id}>{file.has_pages ? "Page" : "Part"}</label>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        aria-describedby={`${id}-of`}
        aria-invalid={isNone || undefined}
        value={typed ?? shown}
        onFocus={(event) => {
          event.target.select();
        }}
        onChange={(event) => {
          setTyped(event.target.value);
          setNone(false);
        }}
        onBlur={() => {
          if (!isNone) go();
        }}
      />
      <button
        type="button"
        className="tool attached-next"
        aria-label={`Next ${what}`}
        aria-disabled={n >= file.parts - 1 || undefined}
        onClick={() => {
          if (n < file.parts - 1) turn(n + 1);
        }}
      >
        <Icon name="right" />
      </button>
      <span id={`${id}-of`} className={isNone ? "field-error" : "quiet"}>
        {isNone
          ? `There is no ${what} ${typed}.`
          : file.has_pages && file.first_page !== 1
            ? `sheet ${count(n + 1)} of ${count(file.parts)}${last === null ? "" : `, the last is page ${last}`}`
            : `of ${count(file.parts)}`}
      </span>
    </form>
  );
}

/** Where the printed numbers do not begin with the first sheet, it is said once. */
function PageNumbers({ file, n }: { file: SourceFile; n: number }) {
  const shared = useAttached();
  const { busy, error, run } = useAction();
  const [open, setOpen] = useState(false);
  const number = pageOf(file, n);
  const [typed, setTyped] = useState(`${number ?? ""}`);
  const id = useId();
  if (shared === null) return null;
  if (!open)
    return (
      <button
        type="button"
        className="link-button"
        onClick={() => {
          setOpen(true);
        }}
      >
        {file.first_page === 1 ? "Set the page numbers" : "Change the page numbers"}
      </button>
    );
  const printed = Number(typed);
  const isNumber = /^\s*\d{1,5}\s*$/.test(typed) && printed >= 1;
  return (
    <form
      className="attached-numbers"
      onSubmit={(event) => {
        event.preventDefault();
        if (!isNumber) return;
        const { id: file_id, recording_id } = file;
        void run(async () => {
          await shared.change(file_id, { first_page: printed - n, recording_id });
          setOpen(false);
        });
      }}
    >
      <div className="field">
        <label htmlFor={id}>Number printed on this page</label>
        <input
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          autoFocus
          aria-describedby={`${id}-help`}
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
          }}
        />
        <p id={`${id}-help`} className="quiet">
          {`All ${counted(file.parts, "page")} are counted from this one.`}
        </p>
      </div>
      {error !== null && <p role="alert">{attachedMessage(error)}</p>}
      <div className="actions">
        <Button type="submit" busy={busy || !isNumber}>
          Save
        </Button>
        <Button
          onClick={() => {
            setOpen(false);
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

function Picture({ file, n, name }: { file: SourceFile; n: number; name: string }) {
  const [state, setState] = useState<"coming" | "here" | "failed">("coming");
  const [turn, setTurn] = useState(0);
  // Whoever turns many pages at once wants the last of them, and each takes the server a second.
  const [isDue, setIsDue] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setIsDue(true);
    }, 200);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  return (
    <div className="attached-picture">
      {state === "failed" ? (
        <Notice tone="attention">
          <p>This page could not be shown.</p>
          <Button
            onClick={() => {
              setState("coming");
              setTurn(turn + 1);
            }}
          >
            Try again
          </Button>
        </Notice>
      ) : !isDue ? (
        <div className="attached-coming" />
      ) : (
        <img
          key={turn}
          className={state === "coming" ? "attached-coming" : undefined}
          src={pictureOf(file.id, n)}
          alt={`${name}, as it was sent`}
          onLoad={() => {
            setState("here");
          }}
          onError={() => {
            setState("failed");
          }}
        />
      )}
    </div>
  );
}
