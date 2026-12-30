import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useAction } from "../action";
import { apiFor } from "../api";
import { BookLayout } from "../exports/BookLayout";
import { dropLook, keepLook, lookOf, settleLook } from "../exports/lookDrafts";
import { Checks } from "../exports/Checks";
import { Everything } from "../exports/Everything";
import { LookPages, usePages, useVisit } from "../exports/LookPages";
import { NotSavedYet } from "../exports/NotSavedYet";
import { Past } from "../exports/Past";
import { askedFor, type BookLayout as Layouts, type BookLook, type Pdf } from "../exports/types";
import { useBookLayout } from "../exports/useBookLayout";
import { useChecks } from "../exports/useChecks";
import { useExports } from "../exports/useExports";
import { useStay } from "../exports/useStay";
import {
  hasPhotoList,
  NamesInFile,
  onlyOf,
  useChoice,
  useScope,
  WhatToInclude,
  WhatToMake,
} from "../exports/WhatToInclude";
import { kindName, lookAbout, lookName, sizeName, unsavedIn } from "../exports/words";
import { exportMessage, isUnanswered, notBegunMessage } from "../messages";
import { codeOf, useMe, useSession } from "../session";
import { Button, ButtonLink } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { NotSaved, onlyInWindow } from "../ui/NotSaved";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { useOnce } from "../useOnce";
import { useOutline } from "../writing/outline";
import { may } from "../writing/places";
import { isTooLong, tidy } from "../writing/title";
import { everyPiece } from "../writing/tree";
import type { OutlineData } from "../writing/types";
import { WaitingWords } from "../writing/UnsentWords";
import { useDesks, useNews } from "../writing/useDesks";

export function Export() {
  const { user_key, role } = useMe();
  const { outline, error, drafts, reload, busy } = useOutline();
  const news = useNews();
  const navigate = useNavigate();
  const { state } = useLocation() as { state: unknown };
  const [isSaved] = useState(
    () => typeof state === "object" && state !== null && "lookSaved" in state,
  );
  // Said once, and not again when someone comes back to this page.
  useOnce(() => {
    if (isSaved) void navigate("/export", { replace: true, state: null });
  });
  const [choice, setChoice] = useChoice(user_key);
  const scope = useScope(outline, choice);
  const only = onlyOf(choice);
  const name = kindName(choice.kind);
  const choose = (now: typeof choice) => {
    setChoice(now);
    setEmpty(false);
    making.clear();
  };
  const list = useExports();
  const making = useAction();
  const [isEmpty, setEmpty] = useState(false);
  /** What is not saved, while the question about it is open. */
  const [unsaved, setUnsaved] = useState<string[] | null>(null);
  const id = useId();

  // How many times all changes of the outline have been answered: the book is another one then.
  const [wasBusy, setWasBusy] = useState(busy);
  const [saves, setSaves] = useState(0);
  if (wasBusy !== busy) {
    setWasBusy(busy);
    if (!busy) setSaves(saves + 1);
  }

  // What was on its way may be saved now, and is in the book then.
  const now = `${news.waiting.map(({ piece }) => piece).join()} ${saves}`;
  const looked = useChecks(scope, only, choice.names, now);
  const { hasIndex, hasNames, hasPhotos } = looked;

  const make = () =>
    void making.run(async () => {
      const body = {
        ...{ layout: choice.kind, ...askedFor(scope, only, choice.names) },
        ...(hasPhotoList(choice) ? { photo_list: true } : {}),
      };
      try {
        list.add(await apiFor(user_key).post<Pdf>("/exports", body));
      } catch (cause) {
        const code = codeOf(cause);
        if (code === "not_found") void reload(); // the list is of what is there now
        if (isUnanswered(code)) void list.ask(); // it may have been begun
        throw cause;
      }
    });
  const start = () => {
    making.clear();
    setEmpty(scope?.length === 0);
    if (scope?.length === 0) return;
    const names = unsavedIn(drafts, news, outline, scope);
    if (names.length > 0) setUnsaved(names);
    else make();
  };
  const problem = isEmpty
    ? outline !== null
      ? "Choose at least one chapter first."
      : error === null
        ? "The outline is still being opened. Choose from it when it is there."
        : "The outline could not be opened, so there is nothing to choose from yet. Try again above, or make the whole book."
    : making.error === null
      ? null
      : notBegunMessage(name, making.error);

  return (
    <Layout menu account>
      <div className="export">
        <Title>Export</Title>
        {isSaved && (
          <Notice tone="done">
            <p role="status">
              The look is saved. The next PDF or Word file has it. Those that are made already stay
              as they are.
            </p>
          </Notice>
        )}
        <WaitingWords />
        <div className="export-columns">
          <Checks {...{ scope, outline, looked }} kind={choice.kind} />
          <section className="export-part export-choice" aria-labelledby={id}>
            <h2 id={id}>What to include</h2>
            <WhatToInclude
              {...{ outline, choice, hasIndex, hasPhotos }}
              labelledBy={id}
              onChoose={choose}
            />
            {choice.what === "some" && outline === null && error !== null && (
              <Notice tone="error">
                <p>{error}</p>
                <Button onClick={() => void reload()}>Try again</Button>
              </Notice>
            )}
            <WhatToMake {...{ choice, hasIndex }} onChoose={choose} />
            <NamesInFile {...{ choice, hasNames }} onChoose={choose} />
            <Button kind="main" busy={making.busy} onClick={start}>
              Make {name}
            </Button>
            {problem !== null && (
              <Notice tone="error">
                <p>{problem}</p>
              </Notice>
            )}
            <p className="quiet">You can keep writing while it is made.</p>
            <p role="status">{list.said}</p>
          </section>
        </div>
        <Past list={list} />
        {may(role, "arrange the book") && (
          <Everything
            list={list}
            findUnsaved={() => unsavedIn(drafts, news, outline, "everything")}
          />
        )}
        <BookLayout />
        {may(role, "arrange the book") && (
          <p>
            Your book in Word can come in here too, with its footnotes and sources.{" "}
            <Link className="link link-tall" to="/import">
              Bring in a Word file
            </Link>
          </p>
        )}
      </div>
      {unsaved !== null && (
        <NotSavedYet
          {...{ name, unsaved }}
          onMake={make}
          onClose={() => {
            setUnsaved(null);
          }}
        />
      )}
    </Layout>
  );
}

// --- changing the look

const fields = ["title", "subtitle", "author", "names_note"] as const;

/** The server shows the first chapter with so many words, or a story of its own. */
const SHOWN_FROM_WORDS = 50;
const isShown = (outline: OutlineData) =>
  everyPiece(outline).some(
    ({ entry, shelf }) => shelf === "body" && entry.words >= SHOWN_FROM_WORDS,
  );

const chosenOf = ({
  look,
  page_size,
  title,
  subtitle,
  author,
  names_note,
}: BookLook): BookLook => ({
  ...{ look, page_size, title: tidy(title), subtitle: tidy(subtitle), author: tidy(author) },
  names_note: tidy(names_note),
});

const areSame = (one: BookLook, other: BookLook) =>
  JSON.stringify(chosenOf(one)) === JSON.stringify(chosenOf(other));
/** What of it is not as it is in each of the others. */
const changesOf = (now: BookLook, others: readonly BookLook[]): Partial<BookLook> => {
  const look = chosenOf(now);
  const names = Object.keys(look) as (keyof BookLook)[];
  return Object.fromEntries(
    names
      .filter((name) => others.some((other) => other[name] !== look[name]))
      .map((name) => [name, look[name]]),
  );
};

export function ExportLook() {
  const { layout, error, load } = useBookLayout();
  const { user_key } = useMe();
  const { hold, state, askToSignIn } = useSession();
  const desks = useDesks();
  const navigate = useNavigate();
  const saving = useAction();
  /** What was saved last on this page. */
  const [saved, setSaved] = useState<BookLook | null>(null);
  const [now, setNow] = useState<BookLook | null>(null);
  /** What was changed before someone else had signed in here. The rest is as it is saved by now. */
  const [kept] = useState(() => lookOf(user_key));
  const [isBack, setBack] = useState(kept !== null);
  /** What is on its way. */
  const [sent, setSent] = useState<BookLook | null>(null);
  const [news, setNews] = useState<string | null>(null);
  const base = saved ?? layout;
  const chosen = now ?? (base && { ...base, ...kept });
  // While a save is on its way, what was saved before it may be so no longer.
  const isDirty =
    chosen !== null &&
    base !== null &&
    (!areSame(chosen, base) || (sent !== null && !areSame(chosen, sent)));
  if (isBack && base !== null && !isDirty) setBack(false);
  // It goes with this page only if the person wants that, and not when someone else signs in.
  const isLeaving = useRef(false);
  useLayoutEffect(() => {
    if (chosen === null || base === null) return;
    if (isDirty) keepLook(user_key, changesOf(chosen, sent === null ? [base] : [base, sent]));
    else dropLook(user_key);
  }, [chosen, base, sent, isDirty, user_key]);
  useLayoutEffect(
    () => () => {
      if (isLeaving.current) dropLook(user_key);
    },
    [user_key],
  );
  /** Nothing would be lost by leaving, unless the server refuses it. */
  const isOnItsWay = sent !== null && chosen !== null && areSame(chosen, sent);
  const { go, ask, stay, leave } = useStay(isDirty);
  const [signOut, setSignOut] = useState<(() => void) | null>(null);
  // If the session ends, the page stays, with the sign-in over it.
  const dirty = useRef(isDirty);
  useEffect(() => {
    dirty.current = isDirty;
  }, [isDirty]);
  useEffect(() => hold(() => dirty.current, { byHand: true }), [hold]);

  // As it is when the answer comes, and not when Save was pressed.
  const latest = useRef({ chosen, go, leave });
  useLayoutEffect(() => {
    latest.current = { chosen, go, leave };
  });
  const isGone = useRef(false);
  useEffect(() => {
    isGone.current = false;
    return () => {
      isGone.current = true;
    };
  }, []);
  /** The person was asked whether to leave meanwhile, and wants to be here. */
  const stays = useRef(false);

  const save = (body: BookLook) => {
    if (state.status === "in" && state.expired !== undefined) {
      askToSignIn(true);
      return;
    }
    stays.current = false;
    setNews(null);
    setSent(body);
    void saving.run(async () => {
      try {
        await apiFor(user_key).put("/exports/layout", body);
      } finally {
        setSent(null);
      }
      settleLook(user_key, body);
      if (isGone.current) return;
      setSaved(body);
      const { chosen, go, leave } = latest.current;
      if (chosen !== null && !areSame(chosen, body))
        setNews(
          "The look is saved as it was when you pressed Save. What you changed after that is not saved yet.",
        );
      else if (go !== null) leave();
      else if (stays.current) setNews("The look is saved.");
      else void navigate("/export", { state: { lookSaved: true } });
    });
  };
  const stayHere = () => {
    stays.current = true;
    stay();
  };
  const leaveForGood = () => {
    isLeaving.current = true;
    leave();
  };
  const askForWords = (then: () => void) => {
    if (desks.isAtRisk()) setSignOut(() => then);
    else then();
  };
  return (
    <Layout
      menu
      account
      askBeforeSignOut={(signOut) => {
        const then = () => {
          askForWords(signOut);
        };
        if (isDirty) ask(then);
        else then();
      }}
    >
      <div className="export">
        <Title>The look of your book</Title>
        {chosen === null || layout === null ? (
          error === null ? (
            <p className="loading" role="status">
              Looking up how it is set
            </p>
          ) : (
            <Notice tone="error">
              <p>{exportMessage(error)}</p>
              <Button onClick={() => void load()}>Try again</Button>
            </Notice>
          )
        ) : (
          <LookForm
            {...{ layout, news }}
            now={chosen}
            isBack={isBack}
            onChange={(next) => {
              isLeaving.current = false;
              setNow(next);
              // What is said of a save is of what is there then.
              if (sent === null) setNews(null);
            }}
            busy={saving.busy}
            error={saving.error}
            onSave={save}
          />
        )}
      </div>
      {go !== null && (
        <Dialog
          key={`${isOnItsWay}`}
          title={isOnItsWay ? "It is still being saved" : "Leave without saving?"}
          onClose={stayHere}
        >
          <p>
            {isOnItsWay
              ? "You go on by yourself as soon as it is saved. If you leave now, it is most likely saved too, but nothing tells you if it is not."
              : sent !== null
                ? "What you changed since you pressed Save is not saved, and is lost when you leave this page."
                : "What you changed on this page is not saved, and is lost when you leave it."}
          </p>
          <div className="actions">
            <Button onClick={leaveForGood}>
              {isOnItsWay ? "Leave now" : "Leave without saving"}
            </Button>
            <Button kind="main" data-focus="" onClick={stayHere}>
              Stay here
            </Button>
          </div>
        </Dialog>
      )}
      {signOut !== null && (
        <NotSaved
          words={onlyInWindow}
          go="Sign out"
          onGo={() => {
            isLeaving.current = true; // closing has just taken it back
            signOut();
          }}
          onClose={() => {
            isLeaving.current = false;
            setSignOut(null);
          }}
        />
      )}
    </Layout>
  );
}

function LookForm(props: {
  layout: Layouts;
  now: BookLook;
  isBack: boolean;
  onChange: (now: BookLook) => void;
  busy: boolean;
  error: string | null;
  news: string | null;
  onSave: (look: BookLook) => void;
}) {
  const { layout, now, isBack, onChange, busy, error, news, onSave } = props;
  const { outline } = useOutline();
  const [tooLong, setTooLong] = useState<readonly string[]>([]);
  const form = useRef<HTMLFormElement>(null);
  const pages = usePages(layout.looks, now.page_size, useVisit());
  const id = useId();
  useEffect(() => {
    if (tooLong.length > 0) form.current?.querySelector<HTMLElement>("[aria-invalid]")?.focus();
  }, [tooLong]);

  const save = () => {
    const body = chosenOf(now);
    const wrong = fields.filter((field) => isTooLong(body[field]));
    setTooLong(wrong);
    if (wrong.length === 0) onSave(body);
  };
  const field = (name: (typeof fields)[number], label: string, hint: string) => (
    <Field
      {...{ label, hint, name }}
      autoComplete="off"
      value={now[name]}
      error={tooLong.includes(name) ? "Make it 300 characters or shorter." : null}
      onChange={(value) => {
        onChange({ ...now, [name]: value });
      }}
    />
  );
  return (
    <form
      ref={form}
      className="look-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) save();
      }}
    >
      {isBack && (
        <Notice tone="attention">
          <p role="status">What you changed before is still here, but it is not saved.</p>
        </Notice>
      )}
      <div className="look-words">
        {field("title", "Title", "It stands on the title page.")}
        {field("subtitle", "Subtitle", "Leave it empty if there is none.")}
        {field("author", "Author", "As it should be printed.")}
        {field(
          "names_note",
          "Note about changed names",
          "It has a page of its own at the front of the whole book, if people in it have their published names. Leave it empty for no note.",
        )}
      </div>
      <fieldset className="plain">
        <legend>Page size of the printed book</legend>
        <div className="look-sizes">
          {layout.page_sizes.map((size) => (
            <label key={size} className="tick">
              <input
                type="radio"
                name={`${id}-size`}
                checked={now.page_size === size}
                onChange={() => {
                  onChange({ ...now, page_size: size });
                }}
              />
              {sizeName(size)}
            </label>
          ))}
        </div>
        <p className="quiet">The editing draft and the reading copy are always on letter paper.</p>
      </fieldset>
      <fieldset className="plain">
        <legend>Look</legend>
        <p className="quiet">
          {outline === null
            ? "\u00a0" // its line is kept, and it is said when it is known
            : isShown(outline)
              ? "These are pages of your own book."
              : "The pages show a made-up story, until a chapter of yours has 50 words."}
        </p>
        <div className="looks">
          {layout.looks.map((look) => (
            <div key={look} className="look">
              <input
                type="radio"
                name={`${id}-look`}
                id={`${id}-${look}`}
                aria-describedby={`${id}-${look}-about`}
                checked={now.look === look}
                onChange={() => {
                  onChange({ ...now, look });
                }}
              />
              <label htmlFor={`${id}-${look}`} className="look-name">
                {lookName(look)}
                <Icon name="check" />
              </label>
              <p id={`${id}-${look}-about`}>{lookAbout(look)}</p>
              <LookPages look={look} pages={pages} />
            </div>
          ))}
        </div>
      </fieldset>
      {error !== null && (
        <Notice tone="error">
          <p>{`Nothing was saved. ${exportMessage(error)}`}</p>
        </Notice>
      )}
      <p role="status">{news}</p>
      <div className="actions">
        <Button kind="main" type="submit" busy={busy}>
          Save
        </Button>
        <ButtonLink to="/export">Back to Export</ButtonLink>
      </div>
    </form>
  );
}
