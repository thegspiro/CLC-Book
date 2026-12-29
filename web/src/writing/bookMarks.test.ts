import { renderHook, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { fakeServer } from "../testing";
import { useBookMarks } from "./bookMarks";
import { outline, piece } from "./sample";

const mark = (kind: string) => ({
  ...{ id: `${kind}00000000`.slice(0, 12), kind, note: "", excerpt: "\u2014" },
  ...{ on: "words", heading_id: null },
});
/** A chapter with nothing in it that counts as a word. */
const book = (revision: number) =>
  outline({ body: [piece(5, "Dash", [], { kind: "chapter", number: 1, words: 0, revision })] });

test("in Editing a chapter without a counted word is read too, and again when it has changed", async () => {
  const answer = (revision: number, ...kinds: string[]) => ({
    pieces: [{ id: 5, revision, marks: kinds.map(mark) }],
  });
  const server = fakeServer({ "GET /outline/marks": answer(1, "like", "reEdit") });
  const { result, rerender } = renderHook(
    ({ revision, all }) =>
      useBookMarks({
        ...{ userKey: "dash", outline: book(revision), id: 9, live: null, all, on: true },
      }),
    { initialProps: { revision: 1, all: false } },
  );
  expect(server.calls).toEqual([]); // Writing lists only what to come back to
  rerender({ revision: 1, all: true });
  await waitFor(() => {
    expect(result.current.places.map(({ kind }) => kind)).toEqual(["like", "reEdit"]);
  });
  server.routes["GET /outline/marks"] = answer(2, "like");
  rerender({ revision: 2, all: true });
  await waitFor(() => {
    expect(result.current.places.map(({ kind }) => kind)).toEqual(["like"]);
  });
  expect(server.count("GET /outline/marks")).toBe(2);
  expect(result.current.state).toBe("done");
});
