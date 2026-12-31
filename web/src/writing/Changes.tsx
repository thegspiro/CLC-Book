/** What changed between two texts, to read, and the way from one change to the next. */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { forReaders, keysOf } from "../keyNames";
import { Runs } from "../sources/Runs";
import { Icon } from "../ui/Icon";
import {
  rowsOf,
  type Block,
  type Comparison,
  type Line,
  type Part,
  type Row,
  type Run,
} from "./compare";
import { smallOf } from "./photos/facts";
import { captionRuns, sizes, type PhotoAttrs } from "./photos/shape";
import { titled } from "./tree";
import { isIn } from "./typedAhead";
import { count, counted } from "./words";

const NEXT = "Alt+↓";
const BEFORE = "Alt+↑";
const forKeys = (keys: string) =>
  forReaders(keys).replace("↓", "ArrowDown").replace("↑", "ArrowUp");

const Words = ({ runs }: { runs: readonly Run[] }) =>
  runs.map(({ text, bold, italic, signs = [] }, index) => {
    const words = italic ? <em>{text}</em> : text;
    return (
      <span key={index}>
        {bold ? <strong>{words}</strong> : words}
        {signs.map((sign, at) => (
          <sup key={at} className={sign === "[?]" ? "note-sign note-sign-needed" : "note-sign"}>
            <span className="sr-only">{sign === "[?]" ? " Source needed " : " Footnote "}</span>
            {sign}
          </sup>
        ))}
      </span>
    );
  });

/** With a sign for the eye, and a word for a screen reader, which says neither by itself. */
function PartWords({ part }: { part: Exclude<Part, { break: true }> }) {
  const { how, runs } = part;
  if (how === "same") return <Words runs={runs} />;
  const isAdded = how === "added";
  return (
    <span className={isAdded ? "words-added" : "words-removed"}>
      <span className="sign" aria-hidden="true">
        {isAdded ? "+" : "−"}
      </span>
      <span className="sr-only">{` ${how}: `}</span>
      <Words runs={runs} />
      <span className="sr-only">{` end of ${how}. `}</span>
    </span>
  );
}

/** Each paragraph of what was one, or is one now. */
function paragraphsOf(parts: readonly Part[]) {
  const found: { parts: Exclude<Part, { break: true }>[]; before: "added" | "removed" | null }[] = [
    { parts: [], before: null },
  ];
  for (const part of parts)
    if ("break" in part) found.push({ parts: [], before: part.how });
    else found.at(-1)?.parts.push(part);
  return found;
}

/** By its caption, as it may be a photo that is no longer there. */
function PhotoName({ photo }: { photo: PhotoAttrs | null }) {
  if (photo === null) return "Photo";
  const { size, caption } = photo;
  const name = size === "text" ? "Photo" : `Photo, ${sizes[size]}`;
  if (caption === null) return `${name}, with the caption of the library`;
  if (caption.length === 0) return `${name}, without a caption`;
  return (
    <>
      {`${name}: `}
      <Words runs={captionRuns(caption)} />
    </>
  );
}

/** In a room that is as large for each, so that nothing moves when it comes. */
function SmallPhoto({ id }: { id: number }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="compared-photo-small">
      {failed ? (
        "No picture yet"
      ) : (
        <img
          src={smallOf(id)}
          alt=""
          loading="lazy"
          onError={() => {
            setFailed(true);
          }}
        />
      )}
    </span>
  );
}

const PhotoLine = ({ photo }: { photo: PhotoAttrs | null }) => (
  <span className="compared-photo">
    {photo !== null && <SmallPhoto key={photo.photo_id} id={photo.photo_id} />}
    <span>
      <PhotoName photo={photo} />
    </span>
  </span>
);

function LineWords({ line, children }: { line: Line; children: ReactNode }) {
  const { kind, sign, within } = line;
  const place = `line line-${kind} within-${within.length}${within.includes("quote") ? " line-quote" : ""}`;
  if (kind === "scene")
    return (
      <p className={place}>
        <span aria-hidden="true">{"*\u2003*\u2003*"}</span>
        <span className="sr-only">Scene break</span>
      </p>
    );
  if (kind === "photo")
    return (
      <p className={place} dir="auto">
        <PhotoLine photo={line.photo} />
      </p>
    );
  const words = (
    <>
      {sign !== null && <span className="line-sign">{sign}</span>}
      {children}
    </>
  );
  if (kind === "section")
    return (
      <h2 className={place} dir="auto">
        {words}
      </h2>
    );
  if (kind === "topic")
    return (
      <h3 className={place} dir="auto">
        {words}
      </h3>
    );
  return (
    <p className={place} dir="auto">
      {words}
    </p>
  );
}

const names = {
  ...{ paragraph: "paragraph", section: "section heading", topic: "topic heading" },
  ...{ scene: "scene break", photo: "photo" },
};
function labelOf({ is, line: { kind, text } }: Block): string {
  const what =
    kind === "scene" || kind === "photo" || text.trim() !== "" ? names[kind] : "empty line";
  return {
    ...{ added: `Added ${what}`, removed: `Removed ${what}` },
    ...{ moved: `Moved here`, left: `Moved from here` },
    ...{ changed: "", same: "" },
  }[is];
}
const signs = { added: "+", removed: "−", moved: "→", left: "←", changed: "", same: "" };

/** So much of a paragraph that was moved is said where it stood. The rest is where it is now. */
const FIRST_WORDS = 8;
function beginning(text: string): string {
  const words = text.trim().split(/\s+/);
  const some = words.slice(0, FIRST_WORDS).join(" ").slice(0, 80);
  return some.length < text.trim().length ? `“${some}…”` : `“${some}”`;
}

function BlockView({ block }: { block: Block }) {
  const { is, line, parts, notes } = block;
  if (is === "same")
    return (
      <LineWords line={line}>
        <Words runs={line.runs} />
      </LineWords>
    );
  const label = labelOf(block);
  return (
    <div className={`diff diff-${is}`}>
      {label !== "" && (
        <p className="diff-label">
          <span aria-hidden="true">{signs[is]}</span> {label}
        </p>
      )}
      {is === "changed" ? (
        paragraphsOf(parts).map(({ parts, before }, index) => (
          <div key={index} className="contents">
            {before !== null && (
              <p className="diff-label">
                <span aria-hidden="true">{before === "added" ? "+ ¶" : "− ¶"}</span>{" "}
                {before === "added" ? "Divided here" : "Joined here"}
              </p>
            )}
            <LineWords line={index === 0 ? line : { ...line, sign: null }}>
              {parts.map((part, at) => (
                <PartWords key={at} part={part} />
              ))}
            </LineWords>
          </div>
        ))
      ) : is === "left" ? (
        <p className="diff-note" dir="auto">
          {line.kind === "photo" ? <PhotoLine photo={line.photo} /> : beginning(line.text)}
        </p>
      ) : (
        (line.text.trim() !== "" || line.kind === "scene" || line.kind === "photo") && (
          <LineWords line={line}>
            <Words runs={line.runs} />
          </LineWords>
        )
      )}
      {notes.map((note, index) => (
        <p key={index} className="diff-note">
          {typeof note === "string" ? note : <Runs runs={note} />}
        </p>
      ))}
    </div>
  );
}

const Blocks = ({ blocks }: { blocks: readonly Block[] }) =>
  blocks.map((block, index) => <BlockView key={index} block={block} />);

function Fold({ row }: { row: Extract<Row, { is: "fold" }> }) {
  const [open, setOpen] = useState(false);
  const { blocks, paragraphs, to, isAround } = row;
  const others = blocks.some(({ line }) => line.kind === "photo") ? "Photos" : "Headings";
  const what = paragraphs === 0 ? others : counted(paragraphs, "paragraph");
  const words = isAround ? `${what} around it in the chapter` : `${what} with no change`;
  return (
    <>
      <button
        type="button"
        className="diff-fold"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        <Icon name={open ? "down" : "right"} />
        <span>
          {words}
          {to !== null && !isAround && `, as far as “${titled(to)}”`}
        </span>
      </button>
      {open ? (
        <Blocks blocks={blocks} />
      ) : (
        <p className="diff-left-out">{`${words}, left out here.`}</p>
      )}
    </>
  );
}

/** Which change is on the page now, and the way to the next. */
function useSteps(changes: number) {
  const host = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState<number | null>(null);
  const go = (way: 1 | -1, focus: boolean) => {
    const all = [...(host.current?.querySelectorAll<HTMLElement>("[data-change]") ?? [])];
    const box = (index: number | null) =>
      index === null ? undefined : all[index]?.getBoundingClientRect();
    const own = box(now);
    let to: number;
    if (now !== null && own !== undefined && own.bottom >= 0 && own.top <= window.innerHeight)
      to = now + way;
    // Whoever has scrolled away goes on from what they see.
    else if (way === 1) to = all.findIndex((_, index) => (box(index)?.top ?? 0) > 0);
    else to = all.findLastIndex((_, index) => (box(index)?.top ?? 0) < 0);
    // Where there is none that way, the first press still leads to one.
    if (to === -1 && now === null) to = way === 1 ? 0 : all.length - 1;
    const next = all[to];
    if (next === undefined) return;
    setNow(to);
    next.scrollIntoView({ block: "start" });
    if (focus) next.focus({ preventScroll: true });
  };
  const latest = useRef(go);
  useEffect(() => {
    latest.current = go;
  });
  // When a tablet is turned, all lines are divided anew. The change that someone was at must not
  // go under what stands above it then.
  useEffect(() => {
    const own = now === null ? null : host.current?.querySelector(".change-now");
    if (!own) return;
    /** Whether it begins where it can be seen. */
    const isClear = () => {
      const { top } = own.getBoundingClientRect();
      // Up to the end of that is a little less than the room that is kept for it.
      return top >= parseFloat(getComputedStyle(own).scrollMarginTop) - 12 && top < innerHeight;
    };
    // It has just been brought there, also where what stands above it is not measured yet.
    let wasClear = true;
    let broughtTo = scrollY;
    let frame = 0;
    const sizeNow = () => `${innerWidth} ${innerHeight}`;
    let size = sizeNow();
    const onScroll = () => {
      // Safari may tell of a scroll in the new size before it tells of the size. That is not
      // somebody who goes elsewhere, and nor is what was scrolled here.
      if (frame !== 0 || size !== sizeNow() || scrollY === broughtTo) return;
      broughtTo = -1;
      wasClear = isClear();
    };
    const settle = () => {
      cancelAnimationFrame(frame);
      // The notices above it are measured in the first frame.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (wasClear && !isClear()) {
            own.scrollIntoView({ block: "start" });
            broughtTo = scrollY;
          } else wasClear = isClear();
          size = sizeNow();
        });
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", settle);
    // How high the notices are is written there, in Safari sometimes later than in those frames.
    const notices = new MutationObserver(settle);
    notices.observe(document.documentElement, { attributeFilter: ["style"] });
    // Whoever went on just as it was turned was brought to where the change is clear of the
    // notices as they were before.
    settle();
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", settle);
      notices.disconnect();
    };
  }, [now]);
  useEffect(() => {
    if (changes === 0) return;
    const onKey = (event: KeyboardEvent) => {
      const { key, altKey, ctrlKey, metaKey, shiftKey, target } = event;
      if (!altKey || ctrlKey || metaKey || shiftKey) return;
      if (key !== "ArrowDown" && key !== "ArrowUp") return;
      if (isIn(target, "input, textarea, select, dialog, [aria-haspopup], [role='menu']")) return;
      event.preventDefault();
      latest.current(key === "ArrowDown" ? 1 : -1, true);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [changes]);
  return { host, now, go };
}

export function Changes({ comparison }: { comparison: Comparison }) {
  const { changes } = comparison;
  const rows = useMemo(() => {
    let number = 0;
    return rowsOf(comparison).map((row) => ({
      row,
      number: row.is === "change" ? number++ : null,
    }));
  }, [comparison]);
  const { host, now, go } = useSteps(changes);
  const step = (way: 1 | -1, name: string, keys: string, isEnd: boolean) => (
    <button
      type="button"
      className="tool tool-step"
      title={`${name} (${keysOf(keys)})`}
      aria-label={name}
      aria-keyshortcuts={forKeys(keys)}
      aria-disabled={isEnd || undefined}
      onClick={() => {
        if (!isEnd) go(way, false);
      }}
    >
      <Icon name={way === 1 ? "down" : "up"} />
      <span className="step-name">{way === 1 ? "Next" : "Previous"}</span>
    </button>
  );
  return (
    <>
      {changes > 0 && (
        <div className="change-steps" role="group" aria-label="Go through the changes">
          {step(-1, "Previous change", BEFORE, now === 0)}
          <p role="status">
            {now === null
              ? counted(changes, "change")
              : `Change ${count(now + 1)} of ${count(changes)}`}
          </p>
          {step(1, "Next change", NEXT, now === changes - 1)}
        </div>
      )}
      <div ref={host} className="compared">
        {rows.map(({ row, number }, index) =>
          row.is === "fold" ? (
            <Fold key={index} row={row} />
          ) : row.is === "same" ? (
            <Blocks key={index} blocks={row.blocks} />
          ) : (
            <div
              key={index}
              className={`change${number === now ? " change-now" : ""}`}
              data-change=""
              role="group"
              aria-label={`Change ${(number ?? 0) + 1} of ${changes}`}
              tabIndex={-1}
            >
              <Blocks blocks={row.blocks} />
            </div>
          ),
        )}
      </div>
    </>
  );
}
