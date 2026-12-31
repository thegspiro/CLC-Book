import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, test } from "vitest";
import { Problems } from "./Problems";
import { problem } from "./sample";

const show = (n: number) =>
  render(
    <MemoryRouter>
      <Problems
        problems={Array.from({ length: n }, (_, i) => problem(`k${i}`, "name_untagged"))}
        at={{ piece_id: 3, title: "A rented hall" }}
        isFine={() => false}
        tick={() => undefined}
      />
    </MemoryRouter>,
  );
const link = { name: "Find mentions of Thomas Avery" };

test("one sentence above the list says how to settle many names", () => {
  show(6);
  const sentence = screen.getByText(/is named without a tag in many places/);
  const list = screen.getByRole("list");
  expect(sentence.compareDocumentPosition(list)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(list.contains(screen.getByRole("link", link))).toBe(false);
  expect(screen.getByRole("link", link).getAttribute("href")).toBe("/people/mentions?of=7");
});

test("a few names are only in the list", () => {
  show(4);
  expect(screen.queryByText(/in many places/)).toBeNull();
  expect(screen.queryByRole("link", link)).toBeNull();
});
