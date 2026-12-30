/** The way to formatter.worker.ts. There is one for the whole site, from when it is first asked. */

import type { FormattedNote, Footnote, Source } from "../../../citations/src/index.ts";
import type { Edition } from "./types";

export interface Ask {
  /** Its number, which comes back with the answer. */
  ask: number;
  edition: Edition;
  notes: Footnote[];
  /** Left out if they are the same as the last time. */
  sources?: Source[];
}
export interface Answer {
  /** 0 says only that it is there. */
  ask: number;
  /** Null if it could not be done. */
  made: FormattedNote[] | null;
  /** Only if something is wrong with it, and not if it could not be fetched. */
  why?: string;
}

/** "none": this browser cannot do it beside the page, so the page has to do it itself. */
export type Made = FormattedNote[] | "failed" | "none";

/** One that has not answered in this time will not, even with a slow connection. */
const PATIENCE_MS = 30_000;

interface Beside {
  worker: Worker;
  sources: readonly Source[] | null;
  waiting: Map<number, (made: Made) => void>;
  /** Runs out when it is silent for too long, and only while something is waited for. */
  timer: ReturnType<typeof setTimeout> | undefined;
}

let beside: Beside | null = null;
let cannot = false;
let last = 0;

function end(how: "failed" | "none"): void {
  const ended = beside;
  beside = null;
  clearTimeout(ended?.timer);
  ended?.worker.terminate();
  for (const tell of ended?.waiting.values() ?? []) tell(how);
}

function listen(to: Beside): void {
  clearTimeout(to.timer);
  if (to.waiting.size === 0) return;
  to.timer = setTimeout(() => {
    if (beside === to) end("failed");
  }, PATIENCE_MS);
}

function start(): Beside {
  const worker = new Worker(new URL("./formatter.worker.ts", import.meta.url), { type: "module" });
  const made: Beside = { worker, sources: null, waiting: new Map(), timer: undefined };
  let isThere = false;
  worker.onmessage = ({ data: { ask, made: notes, why } }: MessageEvent<Answer>) => {
    isThere = true;
    if (why !== undefined) console.error(why);
    made.waiting.get(ask)?.(notes ?? "failed");
    made.waiting.delete(ask);
    listen(made);
  };
  worker.onerror = () => {
    if (beside !== made) return;
    if (!isThere) cannot = true;
    end(isThere ? "failed" : "none");
  };
  return made;
}

export const canAskBeside = () => typeof Worker !== "undefined" && !cannot;

/** The footnotes of a text in their order, and `sources` with all that they cite. */
export async function askBeside(
  edition: Edition,
  notes: readonly Footnote[],
  sources: Source[],
): Promise<Made> {
  if (!canAskBeside()) return "none";
  try {
    beside ??= start();
  } catch {
    cannot = true;
    return "none";
  }
  const { worker, waiting } = beside;
  const now = beside;
  const ask = ++last;
  const isNew = beside.sources !== sources;
  beside.sources = sources;
  return new Promise((tell) => {
    waiting.set(ask, tell);
    if (waiting.size === 1) listen(now);
    const all: Ask = { ask, edition, notes: [...notes], ...(isNew ? { sources } : {}) };
    try {
      worker.postMessage(all);
    } catch (error) {
      console.error(error);
      cannot = true;
      end("none");
    }
  });
}

/** After it failed, as with no connection. What could not be loaded is asked for anew only then. */
export function startAgain(): void {
  cannot = false;
  end("failed");
}
