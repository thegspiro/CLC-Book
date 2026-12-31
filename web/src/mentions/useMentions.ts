import { useCallback, useEffect, useRef, useState } from "react";
import { apiFor } from "../api";
import { codeOf, isEnded, useMe, useSession } from "../session";
import * as changes from "../writing/changes";
import { useOutline } from "../writing/outline";
import { counted } from "../writing/words";
import { spotsOf, type Answer, type Mentions } from "./types";

export interface News {
  words: string;
  /** What Undo takes back, if anything. */
  undo: { step: changes.Step | null; refused: Answer[] } | null;
}

interface List {
  /** What was asked. */
  asked: string;
  found: Mentions;
}

const none: ReadonlySet<string> = new Set();

/**
 * The places that name one record, or any, and the answers to them. An answer takes its place out
 * of the list at once. Those that are given while one is on its way go together in the next step.
 */
export function useMentions(
  about: number | null,
  { refused, isUsed }: { refused: boolean; isUsed: boolean },
  nameOf: (id: number) => string | undefined,
) {
  const { user_key } = useMe();
  const { state, ended } = useSession();
  const { change } = useOutline();
  const [own] = useState(() => apiFor(user_key));
  const [list, setList] = useState<List | null>(null);
  const [answered, setAnswered] = useState(none);
  const [failed, setFailed] = useState<{ code: string; about: "reading" | "an answer" } | null>(
    null,
  );
  const [news, setNews] = useState<News | null>(null);
  const [sending, setSending] = useState(0);
  const [turn, setTurn] = useState(0);
  // The same as the state, for the work that goes on between two renders.
  const latest = useRef<List | null>(null);
  const waiting = useRef<Answer[]>([]);
  // Everything goes through here, one after another, so that no list is older than an answer.
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const inLine = (work: () => Promise<void>) => {
    line.current = line.current.then(work);
  };

  const fail = (cause: unknown, what: "reading" | "an answer") => {
    const code = codeOf(cause);
    if (isEnded(code)) ended(code);
    else setFailed({ code, about: what });
  };
  const read = async (asked: string) => {
    try {
      const found = await own.post<Mentions>("/mentions/find", JSON.parse(asked) as object);
      latest.current = { asked, found };
      setList(latest.current);
      setFailed((now) => (now?.about === "reading" ? null : now));
    } catch (cause) {
      fail(cause, "reading");
    }
  };

  const asked = JSON.stringify({ subject_id: about, refused });
  // After signing in again it is asked once more.
  const isIn = state.status === "in" && state.expired === undefined;
  const reading = useRef(read);
  useEffect(() => {
    reading.current = read;
  });
  useEffect(() => {
    if (isIn && isUsed) inLine(() => reading.current(asked));
  }, [asked, isIn, isUsed, turn]);

  const send = async () => {
    const all = waiting.current;
    waiting.current = [];
    const now = latest.current;
    if (all.length === 0 || now === null) return;
    // With what the pieces are now, as an answer before this one has changed them. A place is only
    // the same one if the same words are still there.
    const there = new Map(spotsOf(now.found).map((spot) => [spot.id, spot]));
    const yes = all.flatMap((one) => {
      const spot = there.get(one.spot.id);
      return one.say === "yes" && spot !== undefined ? [{ ...one, spot }] : [];
    });
    const no = all.filter(({ say }) => say === "no");
    const again = all.filter(({ say }) => say === "again");
    const said: string[] = [];
    let step: changes.Step | null = null;
    let isRefused = false;
    try {
      if (no.length > 0) {
        await own.post("/mentions/refuse", placesOf(no));
        isRefused = true;
        said.push(
          no.length === 1
            ? `You said no to “${no[0]?.spot.mention.words ?? ""}”.`
            : `You said no in ${counted(no.length, "place")}.`,
        );
      }
      if (again.length > 0) {
        await own.post("/mentions/unrefuse", placesOf(again));
        said.push(
          again.length === 1
            ? `“${again[0]?.spot.mention.words ?? ""}” will be asked about again.`
            : `${counted(again.length, "place")} will be asked about again.`,
        );
      }
    } catch (cause) {
      fail(cause, "an answer");
    }
    if (yes.length > 0) {
      const outcome = await change(changes.tag(yes));
      if (outcome !== null) {
        const newest = outcome.after.can_undo;
        step = newest?.code === "tag" ? newest : null;
        const [first] = yes;
        const name = first && nameOf(first.subject_id);
        said.push(
          yes.length === 1 && name !== undefined
            ? `“${first?.spot.mention.words ?? ""}” is tagged for “${name}”.`
            : `${counted(yes.length, "place")} ${yes.length === 1 ? "is" : "are"} tagged.`,
        );
      }
    }
    const lost = all.length - yes.length - no.length - again.length;
    if (lost > 0)
      said.push(
        `${counted(lost, "place")} ${lost === 1 ? "was" : "were"} not tagged, because the text was changed in the meantime.`,
      );
    await read(now.asked);
    setAnswered((before) => {
      const after = new Set(before);
      for (const { spot } of all) after.delete(spot.id);
      return after;
    });
    if (said.length > 0) {
      const canUndo = step !== null || isRefused;
      const undo = canUndo ? { step, refused: isRefused ? no : [] } : null;
      setNews({ words: said.join(" "), undo });
    }
  };
  const answer = (given: Answer[]) => {
    waiting.current.push(...given);
    setAnswered((before) => new Set([...before, ...given.map(({ spot }) => spot.id)]));
    setFailed(null);
    setSending((count) => count + 1);
    inLine(async () => {
      await send();
      setSending((count) => count - 1);
    });
  };
  const undo = ({ step, refused: no }: NonNullable<News["undo"]>) => {
    setNews(null);
    setFailed(null);
    setSending((count) => count + 1);
    inLine(async () => {
      try {
        if (no.length > 0) await own.post("/mentions/unrefuse", placesOf(no));
        const outcome = step === null ? null : await change(changes.undo(step));
        if (step === null || outcome !== null) {
          const left = outcome === null ? null : changes.leftBehind(outcome.after);
          const more = no.length > 0 ? " You are asked again where you said no." : "";
          setNews({ words: left === null ? "That is taken back." : left + more, undo: null });
        }
      } catch (cause) {
        fail(cause, "an answer");
      }
      if (latest.current !== null) await read(latest.current.asked);
      setSending((count) => count - 1);
    });
  };

  return {
    /** Null until the answer to what is asked now is there. */
    found: list?.asked === asked ? list.found : null,
    /** The places with an answer that is still on its way. */
    answered,
    error: failed,
    news,
    /** Whether an answer is on its way. */
    busy: sending > 0,
    answer,
    undo,
    /** Reads the list again, and leaves what is said. */
    look: () => {
      setTurn((now) => now + 1);
    },
    tell: (words: string) => {
      setNews({ words, undo: null });
    },
    again: () => {
      setFailed(null);
      setTurn((now) => now + 1);
    },
    clear: useCallback(() => {
      setFailed(null);
      setNews(null);
    }, []),
  };
}

const placesOf = (answers: Answer[]) => ({
  places: answers.flatMap((one) =>
    one.say === "yes"
      ? []
      : one.subject_ids.map((subject_id) => ({ key: one.spot.mention.key, subject_id })),
  ),
});
