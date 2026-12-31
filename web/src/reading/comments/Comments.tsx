import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAction } from "../../action";
import { ApiError } from "../../api";
import { commentMessage } from "../../messages";
import { codeOf } from "../../session";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Notice } from "../../ui/Notice";
import { Blocks, type Mark } from "../Blocks";
import type { Release } from "../types";
import { CommentBar } from "./CommentBar";
import { CommentForm } from "./CommentForm";
import { CommentText } from "./CommentText";
import { ownComments, sendComment, type Own, type OwnComment } from "./comments";
import { hasText, noteCommented, onLeftElsewhere, useDraft } from "./drafts";
import { UnsentText } from "./UnsentText";
import { extent, find, plain, type About } from "./places";
import { useSelection } from "./useSelection";

interface Props {
  slug: string;
  release: Release;
  /** Opens the part as it is now. Fails as a request does, but not for want of a password. */
  reload: () => Promise<void>;
  /** The server wants a password again. */
  closed: () => void;
}

/** Undefined until the server has said it. Null for whoever may read but not comment. */
type Known = Own | null | undefined;

/** Where the reader goes back to from the form. */
type Way = { to: "comment"; id: string } | { to: "line"; line: HTMLElement; top: number } | null;

const buttonId = (id: string) => `comment-${id}`;

/** The text of a part for guests, on whose words they comment. */
export function Comments({ slug, release, reload, closed }: Props) {
  const { blocks } = release;
  const text = useMemo(() => plain(blocks), [blocks]);
  const [own, setOwn] = useState<Known>(undefined);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const sent = useRef<OwnComment[]>([]);
  const newest = useRef<string>(undefined);

  const answered = useEffectEvent((found: Own | null) => {
    setFailed(null);
    if (found === null) {
      setOwn(null);
      return;
    }
    // One that was sent while this was on its way is not in it.
    if (found.name !== "") noteCommented();
    const missing = sent.current.filter((one) => !found.comments.some(({ id }) => id === one.id));
    const comments = [...found.comments, ...missing];
    setOwn({ ...found, name: missing.at(-1)?.name ?? found.name, comments });
    // Their places are those in the part as it is now. Once for each copy, or it would never end.
    if (!comments.every((one) => standsIn(text, one)) && newest.current !== release.published_at) {
      newest.current = release.published_at;
      reload().catch(() => undefined);
    }
  });
  const refused = useEffectEvent((cause: unknown) => {
    if (codeOf(cause) === "guest_password") closed();
    else setFailed(codeOf(cause));
  });
  useEffect(() => {
    const stop = new AbortController();
    const { signal } = stop;
    ownComments(slug, signal).then(
      (found) => {
        if (!signal.aborted) answered(found);
      },
      (cause: unknown) => {
        if (!signal.aborted) refused(cause);
      },
    );
    return () => {
      stop.abort();
    };
  }, [slug, release, attempt]);

  const left = useEffectEvent(closed);
  useEffect(
    () =>
      onLeftElsewhere(() => {
        left();
      }),
    [],
  );

  if (own === undefined || own === null)
    return (
      <>
        <Blocks blocks={blocks} idPrefix="part" />
        {own === null && <UnsentText slug={slug} />}
        {own === undefined && failed !== null && (
          <Notice tone="attention">
            <p>Your comments could not be opened. {commentMessage(failed)}</p>
            <Button
              onClick={() => {
                setAttempt(attempt + 1);
              }}
            >
              Try again
            </Button>
          </Notice>
        )}
      </>
    );
  return (
    <Commented
      {...{ slug, blocks, text, own, reload, closed }}
      added={(made) => {
        sent.current.push(made);
        const others = own.comments.filter(({ id }) => id !== made.id);
        setOwn({ ...own, name: made.name, comments: [...others, made] });
      }}
    />
  );
}

/** Whether its words, if it has any, stand where the server says. */
const standsIn = (text: string, { place, words }: OwnComment) =>
  place === null || extent(text, words, place) !== null;

function Commented(props: {
  slug: string;
  blocks: Release["blocks"];
  text: string;
  own: Own;
  reload: () => Promise<void>;
  closed: () => void;
  added: (made: OwnComment) => void;
}) {
  const { slug, blocks, text, own, reload, closed, added } = props;
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const wholePage = useRef<HTMLDivElement>(null);
  const { chosen, endSelection } = useSelection(root, text);
  const { draft, isKept, change, renewKey, sent } = useDraft(slug);
  const { busy, error, run, clear } = useAction();
  const [asked, setAsked] = useState(0);
  const [news, setNews] = useState("");
  // It was begun before this page was opened, and the reader has not been back at it.
  const [isLeftOver, setLeftOver] = useState(hasText(draft));
  const [shown, setShown] = useState<string | null>(null);
  const from = useRef<Way>(null);
  const back = useRef<{ way: Way } | null>(null);

  const stands = useMemo(() => draft.about && find(text, draft.about), [text, draft.about]);
  const isGone = draft.about !== null && stands === null;

  // Once the form is gone, and the comment has its button in the text.
  useLayoutEffect(() => {
    if (back.current === null) return;
    const { way } = back.current;
    back.current = null;
    if (way?.to === "line" && way.line.isConnected) {
      goToLine(way.line, way.top);
      return;
    }
    const button = way?.to === "comment" ? document.getElementById(buttonId(way.id)) : null;
    const target = button ?? wholePage.current?.querySelector("button");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center" });
  });

  const write = (about: About | null, way: Way) => {
    if (busy) return;
    from.current = way;
    endSelection(); // the form has the words now
    clear();
    setNews("");
    change({ about, isOpen: true });
    setAsked(asked + 1);
  };

  const cancel = () => {
    clear();
    setNews(!hasText(draft) ? "" : "Not sent. What you typed is there when you comment again.");
    back.current = { way: from.current };
    change({ isOpen: false });
  };

  const send = (name: string, said: string, aboutWords: boolean) =>
    void run(async () => {
      const about = aboutWords ? draft.about : null;
      // An earlier try may have arrived, whatever becomes of this one.
      const { mayHaveArrived } = draft;
      const written = { name, said, about };
      const { key } = change({ mayHaveArrived: true });
      let made: OwnComment;
      try {
        made = await sendComment(slug, { key, ...written }).catch((cause: unknown) => {
          if (codeOf(cause) !== "key_used") throw cause;
          return sendComment(slug, { key: renewKey().key, ...written });
        });
      } catch (cause) {
        const isRefused = cause instanceof ApiError && cause.status >= 400 && cause.status < 500;
        if (isRefused) change({ mayHaveArrived });
        const code = codeOf(cause);
        if (code === "guest_password") {
          closed();
          return;
        }
        // Then the form says that the words are gone.
        if (code === "words_gone") await reload();
        throw cause;
      }
      sent();
      back.current = { way: { to: "comment", id: made.id } };
      added(made);
      setNews("Your comment was sent.");
      // It was published again meanwhile.
      if (made.place !== (about && stands)) reload().catch(() => undefined);
    });

  const marks: Mark[] = own.comments.flatMap(({ id: one, place, words, replies }) => {
    const to = place === null ? null : extent(text, words, place);
    if (place === null || to === null) return [];
    const label = `Your comment on “${shortened(words)}”${countOf(replies.length)}`;
    const onPress = () => {
      setShown(one);
    };
    return [{ from: place, to, button: { id: buttonId(one), label, onPress } }];
  });
  if (draft.isOpen && draft.about !== null && stands !== null) {
    const to = extent(text, draft.about.words, stands);
    if (to !== null) marks.push({ from: stands, to });
  }

  const isWriting = draft.isOpen && hasText(draft);
  let bar: Parameters<typeof CommentBar>[0] = { says: "", selected: null };
  if (chosen === "too long")
    bar = {
      says: "That is too much for one comment. Select up to 1,000 characters.",
      selected: chosen,
    };
  else if (chosen !== null && !busy) {
    const name = isWriting ? "Use these words" : "Comment on these words";
    const { about, line } = chosen;
    bar = {
      says: `Words are selected. Press Tab for the button ${name}.`,
      selected: chosen,
      action: {
        name,
        go: () => {
          write(about, line && { to: "line", line, top: window.scrollY });
        },
      },
    };
  } else if (news !== "")
    bar = {
      says: news,
      selected: null,
      onClose: () => {
        setNews("");
      },
    };
  else if (isLeftOver)
    bar = {
      says: "Your comment is not sent yet.",
      selected: null,
      action: {
        name: "Go on writing",
        go: () => {
          change({ isOpen: true });
          setAsked(asked + 1);
        },
      },
      onClose: () => {
        setLeftOver(false);
      },
    };

  const opened = own.comments.find((one) => one.id === shown);
  return (
    <>
      <div ref={root}>
        <Blocks blocks={blocks} idPrefix="part" marks={marks} />
      </div>
      <CommentBar {...bar} />
      <div className="comment-end" ref={wholePage}>
        {draft.isOpen ? (
          <CommentForm
            {...{ draft, isGone, busy, isKept, error, asked, change, send, cancel }}
            knownName={own.name}
            onFocus={() => {
              setLeftOver(false);
            }}
          />
        ) : (
          <>
            <Button
              onClick={() => {
                write(null, null);
              }}
            >
              Comment on the whole page
            </Button>
            <p className="quiet">To comment on some of the words, select them in the text.</p>
          </>
        )}
      </div>
      {own.comments.length > 0 && (
        <section className="comment-list" aria-labelledby={`${id}-list`}>
          <h2 id={`${id}-list`}>Your comments</h2>
          <ul>
            {own.comments.map((comment) => (
              <li key={comment.id}>
                <CommentText comment={comment} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {opened && (
        <Dialog
          title="Your comment"
          sheet
          onClose={() => {
            setShown(null);
          }}
        >
          <CommentText comment={opened} />
        </Dialog>
      )}
    </>
  );
}

/** A paragraph can have the focus only for as long as it has it. */
function goToLine(line: HTMLElement, top: number): void {
  line.tabIndex = -1;
  line.addEventListener(
    "blur",
    () => {
      line.removeAttribute("tabindex");
    },
    { once: true },
  );
  line.focus({ preventScroll: true });
  window.scrollTo(0, top);
}

function shortened(words: string): string {
  const all = words.split(/\s+/);
  return all.length <= 8 ? all.join(" ") : `${all.slice(0, 8).join(" ")} …`;
}

const countOf = (replies: number) =>
  replies === 0 ? "" : `, with ${replies === 1 ? "a reply" : `${replies} replies`}`;
