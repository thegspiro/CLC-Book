/** Footnotes, and sources that are still needed, on the writing screen. */

import { act, render, screen } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../App";
import "../screens/Write"; // or it would be loaded while the clock of the tests stands still
import { rivers, sourcesModel } from "../sources/sample";
import { fakeServer, me } from "../testing";
import { noteAt } from "../writing/notes/numbers";
import { sample } from "../writing/sample";
import { block, cited, footnote, heading, line, needed, said, words } from "../writing/sampleText";
import type { PieceText } from "../writing/types";
import { unsaved } from "../writing/unsaved";

vi.mock("@simplewebauthn/browser", () => ({ browserSupportsWebAuthn: () => true }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("jest", { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
});
afterEach(() => {
  vi.useRealTimers();
  unsaved.clear();
});

const hall: PieceText = {
  ...{ id: 11, kind: "chapter", place: "body", number: 1, title: "A rented hall" },
  ...{ status: "drafting", note: "", words: 20, revision: 4, updated_at: "2026-03-01T09:00:00Z" },
  editing: null,
  text: block(
    "doc",
    line(words("Before anything else.")),
    heading(1, "The first gathering", "gathering"),
    line(words("They met on a Sunday."), footnote("sunday", cited(rivers.id, "12"))),
    line(
      words("Nobody expected it to last. "),
      words("It lasted the winter."),
      needed("winter", "Ask Ruth"),
      words(" It was cold."),
      footnote("cold", said(words("A "), words("very", "italic"), words(" cold one."))),
    ),
  ),
};

function open(path = "/write/11", more: Record<string, object | null | (() => object)> = {}) {
  history.replaceState(null, "", path);
  let revision = hall.revision;
  const server = fakeServer({
    "GET /me": me,
    "GET /outline": sample(),
    "POST /pieces/11/editing": { token: "t", piece: hall },
    "POST /pieces/11/editing/leave": null,
    "PUT /pieces/11/text": () => ({ revision: ++revision, words: 1, saved_at: hall.updated_at }),
    ...sourcesModel().routes,
    ...more,
  });
  const site = { public_origin: "https://book.example.org" };
  render(<App origin={site.public_origin} site={site} />);
  return server;
}
const text = () => screen.findByRole("textbox", { name: /^Text of/ });
const editor = async () => {
  const { editor } = (await text()) as HTMLElement & { editor: Editor };
  return editor;
};
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

test.each([
  ["a footnote", "cold00000000"],
  ["a source that is needed", "winter000000"],
])("a link to %s leads to it", async (_, id) => {
  open(`/write/11#${id}`);
  const { state } = await editor();
  expect(noteAt(state)?.attrs.id).toBe(id);
  await settle();
  // So that opening it again later leads to where it was left.
  expect(location.hash).toBe("");
});
