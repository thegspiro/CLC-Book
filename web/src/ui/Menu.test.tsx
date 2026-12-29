import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { Menu } from "./Menu";

const choose = vi.fn<(what: string) => void>();
const item = (label: string) => ({
  label,
  onSelect: () => {
    choose(label);
  },
});

function show() {
  choose.mockReset();
  render(
    <>
      <Menu
        label="More for Preface"
        items={() => [[item("Rename"), item("Note")], [item("Delete")]]}
      >
        …
      </Menu>
      <p>Elsewhere</p>
    </>,
  );
  return screen.getByRole("button", { name: "More for Preface" });
}
const focused = () => document.activeElement?.textContent;
const press = (key: string) => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key });
};

test("opens with the focus on the first choice, and closes after one", () => {
  const button = show();
  expect(button.getAttribute("aria-haspopup")).toBe("menu");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(focused()).toBe("Rename");
  fireEvent.click(screen.getByRole("menuitem", { name: "Note" }));
  expect(choose.mock.calls).toEqual([["Note"]]);
  expect(screen.queryByRole("menu")).toBeNull();
  // Before the choice runs, so that a dialog it opens knows where to give the focus back.
  expect(document.activeElement).toBe(button);
});

test("the arrows go round, Home and End to the ends, and a letter to its choice", () => {
  const button = show();
  button.focus();
  press("ArrowUp");
  expect(focused()).toBe("Delete");
  press("ArrowDown");
  expect(focused()).toBe("Rename");
  press("End");
  expect(focused()).toBe("Delete");
  press("Home");
  expect(focused()).toBe("Rename");
  press("n");
  expect(focused()).toBe("Note");
});

test("Escape, Tab, and pressing elsewhere close it and choose nothing", () => {
  const button = show();
  for (const leave of [
    () => {
      press("Escape");
    },
    () => {
      press("Tab");
    },
    () => fireEvent.pointerDown(screen.getByText("Elsewhere")),
  ]) {
    fireEvent.click(button);
    expect(screen.getByRole("menu")).toBeTruthy();
    leave();
    expect(screen.queryByRole("menu")).toBeNull();
  }
  expect(choose).not.toHaveBeenCalled();
});

test("a choice can say that it is the one now, and which keys do the same", () => {
  render(
    <Menu
      label="Style"
      items={() => [
        [
          { ...item("Body"), checked: true },
          { ...item("Quote"), checked: false, keys: "Ctrl+Shift+9" },
        ],
      ]}
    >
      Body
    </Menu>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Style" }));
  const [body, quote] = screen.getAllByRole("menuitemradio");
  expect(body?.getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(body);
  expect(quote?.getAttribute("aria-checked")).toBe("false");
  expect(quote?.getAttribute("aria-keyshortcuts")).toBe("Control+Shift+9");
  expect(screen.getByRole("menuitemradio", { name: "Quote" }).textContent).toBe(
    "QuoteCtrl+Shift+9",
  );
});
