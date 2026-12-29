import { useEffect, useId, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useAction } from "../action";
import { apiFor } from "../api";
import { BookLayout } from "../exports/BookLayout";
import { Checks } from "../exports/Checks";
import { LookPages, useVisit } from "../exports/LookPages";
import { Past } from "../exports/Past";
import type { BookLayout as Layouts, BookLook, Pdf } from "../exports/types";
import { useBookLayout } from "../exports/useBookLayout";
import { useExports } from "../exports/useExports";
import { useStay } from "../exports/useStay";
import { useChoice, useScope, WhatToInclude } from "../exports/WhatToInclude";
import { listed, lookAbout, lookName, sizeName, unsavedIn } from "../exports/words";
import { exportMessage } from "../messages";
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
import { isTooLong, tidy } from "../writing/title";
import { everyPiece } from "../writing/tree";
import type { OutlineData } from "../writing/types";
import { WaitingWords } from "../writing/UnsentWords";
import { useDesks, useNews } from "../writing/useDesks";

export function Export() {
  const { user_key } = useMe();
  const { outline, error, drafts, reload } = useOutline();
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
  const list = useExports();
  const making = useAction();
  const [isEmpty, setEmpty] = useState(false);
  /** What is not saved, while the question about it is open. */
  const [unsaved, setUnsaved] = useState<string[] | null>(null);
  const id = useId();

  const make = () =>
    void making.run(async () => {
      const body = { layout: "draft", piece_ids: scope };
      try {
        list.add(await apiFor(user_key).post<Pdf>("/exports", body));
      } catch (cause) {
        if (codeOf(cause) === "not_found") void reload(); // the list is of what is there now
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
    ? "Choose at least one chapter first."
    : making.error === null
      ? null
      : `The PDF was not begun. ${exportMessage(making.error)}`;

  return (
    <Layout menu account>
      <div className="export">
        <Title>Export</Title>
        {isSaved && (
          <Notice tone="done">
            <p role="status">
              The look is saved. The next PDF has it. Those that are made already stay as they are.
            </p>
          </Notice>
        )}
        <WaitingWords />
        <div className="export-columns">
          <Checks
            {...{ scope, outline }}
            // What was on its way may be saved now, and is in the book then.
            now={`${news.waiting.length}`}
          />
          <section className="export-part export-choice" aria-labelledby={id}>
            <h2 id={id}>What to include</h2>
            <WhatToInclude
              {...{ outline, choice }}
              labelledBy={id}
              onChoose={(now) => {
                setChoice(now);
                setEmpty(false);
                making.clear();
              }}
            />
            {!choice.isWhole && outline === null && error !== null && (
              <Notice tone="error">
                <p>{error}</p>
                <Button onClick={() => void reload()}>Try again</Button>
              </Notice>
            )}
            <p>Editing draft: letter, double-spaced, with line numbers</p>
            <Button kind="main" busy={making.busy} onClick={start}>
              Make PDF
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
        <BookLayout />
      </div>
      {unsaved !== null && (
        <Dialog
          title="Some words are not saved yet"
          onClose={() => {
            setUnsaved(null);
          }}
        >
          <p>
            {`What you changed last in ${listed(unsaved)} is not saved yet, so it would not be in the PDF.`}
          </p>
          <div className="actions">
            <Button
              onClick={() => {
                setUnsaved(null);
                make();
              }}
            >
              Make it without them
            </Button>
            <Button
              kind="main"
              data-focus=""
              onClick={() => {
                setUnsaved(null);
              }}
            >
              Not yet
            </Button>
          </div>
        </Dialog>
      )}
    </Layout>
  );
}

// --- changing the look

const fields = ["title", "subtitle", "author"] as const;

/** The server shows the first chapter with so many words, or a story of its own. */
const SHOWN_FROM_WORDS = 50;
const isShown = (outline: OutlineData) =>
  everyPiece(outline).some(
    ({ entry, shelf }) => shelf === "body" && entry.words >= SHOWN_FROM_WORDS,
  );

const chosenOf = ({ look, page_size, title, subtitle, author }: BookLook): BookLook => ({
  ...{ look, page_size, title: tidy(title), subtitle: tidy(subtitle), author: tidy(author) },
});

export function ExportLook() {
  const { layout, error, load } = useBookLayout();
  const [now, setNow] = useState<BookLook | null>(null);
  const chosen = now ?? layout;
  const isDirty =
    now !== null &&
    layout !== null &&
    JSON.stringify(chosenOf(now)) !== JSON.stringify(chosenOf(layout));
  const { go, ask, stay } = useStay(isDirty);
  const { hold } = useSession();
  const desks = useDesks();
  const [signOut, setSignOut] = useState<(() => void) | null>(null);
  // If the session ends, the page stays, with the sign-in over it.
  const dirty = useRef(isDirty);
  useEffect(() => {
    dirty.current = isDirty;
  }, [isDirty]);
  useEffect(() => hold(() => dirty.current), [hold]);

  const askForWords = (leave: () => void) => {
    if (desks.isAtRisk()) setSignOut(() => leave);
    else leave();
  };
  return (
    <Layout
      menu
      account
      askBeforeSignOut={(leave) => {
        const then = () => {
          askForWords(leave);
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
          <LookForm layout={layout} now={chosen} onChange={setNow} />
        )}
      </div>
      {go !== null && (
        <Dialog title="Leave without saving?" onClose={stay}>
          <p>What you changed on this page is not saved, and is lost when you leave it.</p>
          <div className="actions">
            <Button
              onClick={() => {
                stay();
                go();
              }}
            >
              Leave without saving
            </Button>
            <Button kind="main" data-focus="" onClick={stay}>
              Stay here
            </Button>
          </div>
        </Dialog>
      )}
      {signOut !== null && (
        <NotSaved
          words={onlyInWindow}
          go="Sign out"
          onGo={signOut}
          onClose={() => {
            setSignOut(null);
          }}
        />
      )}
    </Layout>
  );
}

function LookForm(props: { layout: Layouts; now: BookLook; onChange: (now: BookLook) => void }) {
  const { layout, now, onChange } = props;
  const { user_key } = useMe();
  const { outline } = useOutline();
  const { busy, error, run } = useAction();
  const [tooLong, setTooLong] = useState<readonly string[]>([]);
  const navigate = useNavigate();
  const form = useRef<HTMLFormElement>(null);
  const visit = useVisit();
  const id = useId();
  useEffect(() => {
    if (tooLong.length > 0) form.current?.querySelector<HTMLElement>("[aria-invalid]")?.focus();
  }, [tooLong]);

  const save = () => {
    const body = chosenOf(now);
    const wrong = fields.filter((field) => isTooLong(body[field]));
    setTooLong(wrong);
    if (wrong.length > 0) return;
    void run(async () => {
      await apiFor(user_key).put("/exports/layout", body);
      void navigate("/export", { state: { lookSaved: true } });
    });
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
      <div className="look-words">
        {field("title", "Title", "It stands on the title page.")}
        {field("subtitle", "Subtitle", "Leave it empty if there is none.")}
        {field("author", "Author", "As it should be printed.")}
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
        <p className="quiet">The editing draft is always on letter paper.</p>
      </fieldset>
      <fieldset className="plain">
        <legend>Look</legend>
        <p className="quiet">
          {outline !== null && !isShown(outline)
            ? "The pages show a made-up story, until a chapter of yours has 50 words."
            : "These are pages of your own book."}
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
              <LookPages look={look} size={now.page_size} visit={visit} />
            </div>
          ))}
        </div>
      </fieldset>
      {error !== null && (
        <Notice tone="error">
          <p>{`Nothing was saved. ${exportMessage(error)}`}</p>
        </Notice>
      )}
      <div className="actions">
        <Button kind="main" type="submit" busy={busy}>
          Save
        </Button>
        <ButtonLink to="/export">Back to Export</ButtonLink>
      </div>
    </form>
  );
}
