import { useEffect, useState } from "react";
import { Route, Routes, useLocation, useParams } from "react-router";
import { api } from "../api";
import { messageFor } from "../messages";
import { codeOf } from "../session";
import { Button } from "../ui/Button";
import { Layout } from "../ui/Layout";
import { Title } from "../ui/Title";
import { Contents } from "./Contents";
import { NotHere, Part } from "./Part";
import { ReadingBar } from "./ReadingBar";
import type { Shelf } from "./types";

/** What is left of the list for somebody who is no guest, until the server has said it anew. */
const withoutGuests = (shelf: Shelf | null): Shelf | null =>
  shelf && {
    ...shelf,
    is_guest: false,
    parts: shelf.parts.filter(({ audience }) => audience === "public"),
  };

/** The pages for guests and the public. Nothing here asks who is signed in. */
export function Reading() {
  const { pathname } = useLocation();
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Goes up when a password was entered or given up, and to try again: all is asked for anew.
  const [visit, setVisit] = useState(0);

  // For each page, since the author may have taken something down or canceled a password.
  useEffect(() => {
    const stop = new AbortController();
    const { signal } = stop;
    api.get<Shelf>("/read", { signal }).then(
      (now) => {
        if (signal.aborted) return;
        setShelf(now);
        setError(null);
      },
      (cause: unknown) => {
        if (!signal.aborted) setError(codeOf(cause));
      },
    );
    return () => {
      stop.abort();
    };
  }, [pathname, visit]);

  const again = () => {
    setError(null);
    setVisit((now) => now + 1);
  };
  const forgetGuests = () => {
    setShelf(withoutGuests);
  };
  const left = () => {
    forgetGuests();
    again();
  };
  const book = shelf?.title.trim() || "The book"; // nothing or only spaces is no title
  const problem = (code: string) => <NoAnswer book={book} code={code} again={again} />;

  let front = (
    <p className="loading" role="status">
      Opening the book
    </p>
  );
  if (error !== null) front = problem(error);
  else if (shelf !== null) front = <Contents shelf={shelf} book={book} entered={again} />;

  return (
    <Layout bar={<ReadingBar book={book} isGuest={shelf?.is_guest ?? false} left={left} />}>
      <Routes>
        <Route index element={front} />
        <Route
          path=":slug"
          element={
            <PartAtAddress
              visit={visit}
              book={book}
              parts={shelf?.parts ?? []}
              entered={again}
              refused={forgetGuests}
              problem={problem}
            />
          }
        />
        <Route path="*" element={<NotHere book={book} />} />
      </Routes>
    </Layout>
  );
}

function PartAtAddress({
  visit,
  ...rest
}: { visit: number } & Omit<Parameters<typeof Part>[0], "slug">) {
  const { slug = "" } = useParams();
  return <Part key={`${visit} ${slug}`} slug={slug} {...rest} />;
}

function NoAnswer(props: { book: string; code: string; again: () => void }) {
  const { book, code, again } = props;
  return (
    <div className="reader">
      <Title late names={`No answer | ${book}`}>
        This page could not be opened
      </Title>
      <p role="alert">{messageFor(code)}</p>
      <div className="actions">
        <Button kind="main" onClick={again}>
          Try again
        </Button>
      </div>
    </div>
  );
}
