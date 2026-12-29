import { useLayoutEffect, useRef, useState } from "react";
import { useSession } from "../session";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";
import { useOutline } from "./outline";
import { RestoredMeanwhile, useRestoredMeanwhile } from "./Restored";
import type { Outcome } from "./restores";
import { findPiece, isPart, numbered } from "./tree";
import { isField, typedAhead, useCalledOff, type CalledOff as Letters } from "./typedAhead";

/** What a chapter on the screen can do for these letters. */
export interface Writing {
  path: string;
  /** Puts them at the cursor. Null while there is no text to write in. */
  putIn: ((words: string) => void) | null;
  /** Gives the keys to the text. */
  focus: () => void;
  /** Scrolls so that the line that is written in is not under what stands above it. */
  keepClear: () => void;
}

/**
 * What was typed on the way to a chapter where nobody went after all, and what came of restoring on
 * a page that was left. It stands under the bar on every screen, and has its room there: what else
 * stays while the page scrolls stands below it.
 */
export function CalledOff({ writing }: { writing: Writing | undefined }) {
  const { state } = useSession();
  const all = useCalledOff();
  const user = state.status === "in" ? state.me.user_key : null;
  const theirs = all.filter((one) => one.user === user);
  const restored = useRestoredMeanwhile();
  if (theirs.length === 0 && restored.length === 0) return null;
  return <Shown all={theirs} restored={restored} writing={writing} />;
}

function Shown(props: { all: Letters[]; restored: Outcome[]; writing: Writing | undefined }) {
  const { all, restored, writing } = props;
  const { outline } = useOutline();
  const [copied, setCopied] = useState<{ id: number; done: boolean } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  /** What had the focus before a button here. */
  const before = useRef<Element | null>(null);
  const latest = useRef(writing);
  useLayoutEffect(() => {
    latest.current = writing;
  });

  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return;
    const { style } = document.documentElement;
    let frame = 0;
    const measure = () => {
      style.setProperty("--notice", `${element.offsetHeight}px`);
      cancelAnimationFrame(frame);
      // The browser may move the page itself first, to hold on to what is on the screen.
      frame = requestAnimationFrame(() => latest.current?.keepClear());
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      style.removeProperty("--notice");
    };
  }, []);

  const remember = (one: EventTarget | null) => {
    if (one instanceof Element && box.current?.contains(one) === false) before.current = one;
  };
  const giveBack = () => {
    // The keys are for the chapter that someone is on the way to, and are held.
    if (typedAhead.isAway()) return;
    const was = before.current;
    const isThere = was instanceof HTMLElement && was.isConnected && was !== document.body;
    if (isThere && (writing === undefined || isField(was))) was.focus({ preventScroll: true });
    else if (writing !== undefined) writing.focus();
    else document.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
  };
  const nameOf = (path: string) => {
    const id = Number(path.split("/")[2]);
    const entry = outline === null ? undefined : findPiece(outline, id)?.entry;
    return entry === undefined || isPart(entry) ? "another page" : `“${numbered(entry)}”`;
  };
  const copy = ({ id, words }: Letters) => {
    const done = (done: boolean) => {
      setCopied({ id, done });
    };
    // Some browsers have no clipboard for a page.
    void (async () => navigator.clipboard.writeText(words))().then(
      () => {
        done(true);
      },
      () => {
        done(false);
      },
    );
    giveBack();
  };
  return (
    <div
      ref={box}
      className="called-off"
      onPointerDownCapture={() => {
        remember(document.activeElement);
      }}
      onFocusCapture={(event) => {
        remember(event.relatedTarget);
      }}
    >
      {restored.length > 0 && <RestoredMeanwhile all={restored} onClosed={giveBack} />}
      {all.length > 0 && (
        <section aria-label="Typed for another page" className="held-notices">
          {all.map((one) => {
            const putIn = writing?.path === one.path ? writing.putIn : null;
            return (
              <Notice key={one.id} tone="attention">
                <p role="status">You typed this for {nameOf(one.path)}. It is not in the text.</p>
                <p className="held-words">{one.words}</p>
                <div className="actions">
                  {putIn !== null && (
                    <Button
                      onClick={() => {
                        typedAhead.close(one);
                        putIn(one.words);
                      }}
                    >
                      Put it in here
                    </Button>
                  )}
                  <Button
                    onClick={() => {
                      copy(one);
                    }}
                  >
                    Copy
                  </Button>
                  <Button
                    onClick={() => {
                      typedAhead.close(one);
                      giveBack();
                    }}
                  >
                    Close
                  </Button>
                </div>
                <p role="status">
                  {copied?.id !== one.id
                    ? null
                    : copied.done
                      ? "Copied."
                      : "This browser did not copy it. Mark it above and copy it yourself."}
                </p>
              </Notice>
            );
          })}
        </section>
      )}
    </div>
  );
}
