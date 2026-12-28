import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { Dialog } from "./Dialog";

test("is named by its title, takes the focus where asked, and Escape asks to close", () => {
  const close = vi.fn();
  render(
    <Dialog title="Add a chapter" onClose={close}>
      <button>Cancel</button>
      <input aria-label="Title" data-focus />
    </Dialog>,
  );
  const dialog = screen.getByRole<HTMLDialogElement>("dialog", { name: "Add a chapter" });
  expect(dialog.open).toBe(true);
  expect(document.activeElement).toBe(screen.getByLabelText("Title"));
  const cancel = new Event("cancel", { cancelable: true });
  fireEvent(dialog, cancel);
  expect(close).toHaveBeenCalledOnce();
  // Whoever shows it decides whether it closes.
  expect(cancel.defaultPrevented).toBe(true);
  expect(dialog.open).toBe(true);
});
