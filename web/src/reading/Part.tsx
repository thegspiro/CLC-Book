import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { api } from "../api";
import { messages } from "../messages";
import { codeOf } from "../session";
import { ButtonLink } from "../ui/Button";
import { Title } from "../ui/Title";
import { Blocks } from "./Blocks";
import { Comments } from "./comments/Comments";
import { UnsentText } from "./comments/UnsentText";
import { PartList } from "./Contents";
import { Enter } from "./Enter";
import type { Release, SharedPart } from "./types";

interface Props {
  slug: string;
  book: string;
  /** All that this reader may open, this one too. */
  parts: readonly SharedPart[];
  entered: () => void;
  /** The server wants a password for it, so what is known of the others may not hold any more. */
  refused: () => void;
  problem: (code: string) => React.ReactNode;
}

type State = { is: "opening" } | { is: "open"; release: Release } | { is: "refused"; code: string };

/**
 * One shared part. Whoever shows it gives it a new key for another part and after a password was
 * entered or given up, so that nothing of what it had stays on the page.
 */
export function Part({ slug, book, parts, entered, refused, problem }: Props) {
  const [state, setState] = useState<State>({ is: "opening" });
  const tellRefused = useEffectEvent(refused);
  const running = useRef<AbortSignal>(null); // for as long as this part is shown
  useEffect(() => {
    const stop = new AbortController();
    const { signal } = stop;
    running.current = signal;
    api.get<Release>(`/read/${encodeURIComponent(slug)}`, { signal }).then(
      (release) => {
        if (!signal.aborted) setState({ is: "open", release });
      },
      (error: unknown) => {
        if (signal.aborted) return;
        const code = codeOf(error);
        setState({ is: "refused", code });
        if (code === "guest_password") tellRefused();
      },
    );
    return () => {
      stop.abort();
    };
  }, [slug]);

  const closed = () => {
    if (running.current?.aborted) return;
    setState({ is: "refused", code: "guest_password" });
    refused();
  };
  /** What is there stays until the answer is. */
  const reload = async () => {
    const signal = running.current;
    try {
      const release = await api.get<Release>(`/read/${encodeURIComponent(slug)}`);
      if (!signal?.aborted) setState({ is: "open", release });
    } catch (error) {
      if (codeOf(error) !== "guest_password") throw error;
      closed();
    }
  };

  if (state.is === "opening") return <Opening book={book} what="page" />;
  if (state.is === "refused") {
    if (state.code === "guest_password")
      return (
        <div className="reader">
          <Title late names={`For guests | ${book}`}>
            This part is for guests
          </Title>
          <p>{messages.guest_password}</p>
          <Enter entered={entered} />
        </div>
      );
    if (state.code === "not_found") return <NotHere book={book} />;
    return problem(state.code);
  }
  const { release } = state;
  const { title, blocks, audience } = release;
  const others = parts.filter((part) => part.slug !== slug);
  return (
    <div className="reader">
      <article>
        <header className="reader-head">
          <Title late names={`${title} | ${book}`} about={slug}>
            {title}
          </Title>
        </header>
        {audience === "guests" ? (
          <Comments {...{ slug, release, reload, closed }} />
        ) : (
          <>
            <Blocks blocks={blocks} idPrefix="part" />
            <UnsentText slug={slug} />
          </>
        )}
      </article>
      {others.length > 0 && (
        <nav className="reader-others" aria-labelledby="other-parts">
          <h2 id="other-parts">Other parts</h2>
          <PartList parts={others} />
        </nav>
      )}
    </div>
  );
}

/** Until the answer is here. The window no longer has the name of what was there before. */
export function Opening({ book, what }: { book: string; what: "book" | "page" }) {
  useLayoutEffect(() => {
    document.title = book;
  }, [book]);
  return (
    <p className="loading" role="status">
      Opening the {what}
    </p>
  );
}

/** The same words whether it was taken down, is private, or never was. */
export function NotHere({ book }: { book: string }) {
  return (
    <div className="reader">
      <Title late names={`Not here | ${book}`}>
        This page is not here
      </Title>
      <p>The address may have a typing mistake, or the page may have been taken down.</p>
      <div className="actions">
        <ButtonLink kind="main" to="/read">
          See what can be read
        </ButtonLink>
      </div>
    </div>
  );
}
